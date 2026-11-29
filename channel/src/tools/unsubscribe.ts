/** unsubscribe: stop watching one pull request, a repository's, everything, or end a repository's scope. */
import { isRepoName } from "../../../lib/github-names.mjs";
import { type Entry, MAX_MUTES } from "../subscriptions.ts";
import { isPrNumber, resolveTarget, same, scopeRepo, scopeStore } from "./args.ts";
import { type Context, err } from "./context.ts";
import { define, scopeArg, target } from "./schema.ts";
import { muteLog } from "./text.ts";
import type { ToolDef, ToolResult } from "./types.ts";

type Args = Record<string, unknown>;
type Pull = { repo: string; pr: number };

/** The tool as listed. With a scope store, it also offers scope. */
export const def = (withScopes: boolean): ToolDef =>
  define(
    "unsubscribe",
    "Stop watching CI",
    "Stop pushing one pull request's CI results: pr, or with no arguments the current branch's pull request, as subscribe takes it. " +
      "whole_repo: true stops every pull request of a repository (repo, default this session's), and all: true stops everything." +
      (withScopes
        ? ' With scope: "repo", end the repository\'s scope, for this project. While a scope covers a repository, unsubscribing one of its pull ' +
          "requests also mutes that pull request in this session, so the scope does not add it back: until it closes, the scope ends, or unmute or " +
          "subscribe names it. whole_repo: true and all: true end the scopes they cover too (whole_repo that repository's, all: true every scope " +
          "of this project), and say so: otherwise the scope would watch everything again within a minute."
        : ""),
    {
      ...target,
      whole_repo: {
        type: "boolean",
        description: "Stop watching every pull request of the repository (repo, default this session's), not just one.",
      },
      all: { type: "boolean", description: "Stop watching everything." },
      ...(withScopes ? { scope: scopeArg } : {}),
    },
  );

const record = (ctx: Context, repo: string | null, pr: number | null, count: number) =>
  ctx.log.write("unsubscribe", { repo, pr, source: "tool", reason: "tool", count });

/** Ends one repository's scope, named by the scope argument. */
async function endNamedScope(args: Args, ctx: Context): Promise<ToolResult> {
  const scopes = scopeStore(ctx, args);
  if (!scopes.ok) return err(scopes.text);
  if (args.pr !== undefined || args.all !== undefined || args.whole_repo !== undefined)
    return err("A scope is ended by its repository alone: pass scope and repo.");
  const r = await scopeRepo(ctx, args);
  if (!r.ok) return err(r.text);
  if (scopes.store.remove(r.repo) === 0) return { text: `No scope is set for ${r.repo}.` };
  // The pull requests the scope held go with it. One Claude, the hook or the branch asked for stays.
  let held = 0;
  for (const e of ctx.subs.list()) {
    if (e.source === "scope" && e.repo.toLowerCase() === r.repo.toLowerCase()) held += ctx.subs.remove(e.repo, e.pr);
  }
  ctx.subs.mutes.endScopeMutes((repo) => same(repo, r.repo));
  ctx.subs.scopeHoldings.delete(r.repo.toLowerCase());
  ctx.log.write("scope_unset", { repo: r.repo, kind: "repo", count: held });
  return { text: `Stopped watching ${r.repo} as a scope (${held} pull request(s) it held).` };
}

/** Whether a scope of this project covers the repository. */
const covered = (ctx: Context, repo: string) => (ctx.scopes?.list() ?? []).some((s) => same(s.repo, repo));

/**
 * Mutes a pull request unsubscribed in a scoped repository, and says so. A scope must not quietly undo an
 * unsubscribe: its next look at the repository, within a minute, would hold the pull request again. The scope honours
 * the mute, which ends when the pull request leaves the open list or the scope ends.
 */
function muteUnderScope(ctx: Context, repo: string, pr: number): string {
  ctx.subs.mutes.remove({ repo, pr }); // a mute of it that ends with the branch would end too soon
  const added = ctx.subs.mutes.add({ repo, pr, whileScoped: true });
  if (added === "full") {
    return ` A scope covers ${repo}, and this session already has ${MAX_MUTES} mutes, so the scope may add PR #${pr} back: unmute one, then unsubscribe again.`;
  }
  ctx.log.write("mute", { ...muteLog({ repo, pr }), source: "unsubscribe_scoped" });
  return ` A scope covers ${repo}, so PR #${pr} is muted in this session and the scope will not add it back: until it closes, the scope ends, or unmute or subscribe names it.`;
}

/**
 * Ends the scopes whole_repo and all cover, and says so: a scope would otherwise refill the list within a minute, and
 * mutes cannot cover the next pull request opened. A scope is the project's, so this ends it for every session of the
 * project, which the answer says.
 */
function endScopes(ctx: Context, repo?: string): string {
  const ended = (ctx.scopes?.list() ?? []).filter((s) => !repo || same(s.repo, repo));
  let note = "";
  for (const s of ended) {
    ctx.scopes?.remove(s.repo);
    ctx.subs.mutes.endScopeMutes((r) => same(r, s.repo));
    ctx.subs.scopeHoldings.delete(s.repo.toLowerCase());
    ctx.log.write("scope_unset", { repo: s.repo, kind: "repo", reason: repo ? "whole_repo" : "all" });
    note += ` The scope on ${s.repo} is ended too, for this project (every session of it), or it would watch them again: subscribe with scope: "repo" sets it again.`;
  }
  return note;
}

/**
 * Mutes the current branch's pull request among those being unsubscribed, and says so. The branch's automatic watch
 * would find it again within minutes, so the mute holds until the session's branch changes. Whoever holds the watch:
 * the automatic watch, the hook's hand-over of a PR just opened, or Claude's own subscribe.
 */
async function muteBranchPr(ctx: Context, repo?: string, pr?: number): Promise<string> {
  const scope = await ctx.readScope();
  const branchPr = (e: Entry) =>
    e.source === "auto" ||
    (!!scope.branch &&
      !!scope.repo &&
      e.repo.toLowerCase() === scope.repo.toLowerCase() &&
      e.last?.headRef === scope.branch);
  const mine = ctx.subs
    .list()
    .filter(
      (e) => branchPr(e) && (!repo || e.repo.toLowerCase() === repo.toLowerCase()) && (pr === undefined || e.pr === pr),
    );
  let note = "";
  for (const e of mine) {
    const added = ctx.subs.mutes.add({ repo: e.repo, pr: e.pr, untilBranchChange: true });
    if (added === "added") ctx.log.write("mute", { ...muteLog({ repo: e.repo, pr: e.pr }), source: "unsubscribe" });
    note +=
      added === "full"
        ? ` This session already has ${MAX_MUTES} mutes, so the branch's automatic watch may add ${e.repo} PR #${e.pr} back.`
        : ` ${e.repo} PR #${e.pr} is the current branch's: it stays unwatched until the branch changes, or until unmute or subscribe.`;
  }
  return note;
}

/** Stops everything. */
async function stopAll(ctx: Context): Promise<ToolResult> {
  const note = (await muteBranchPr(ctx)) + endScopes(ctx);
  const count = ctx.subs.remove();
  record(ctx, null, null, count);
  return { text: `Stopped watching ${count} pull request(s).${note}` };
}

/**
 * Stops every pull request of one repository. Only when asked for by name: with no pr, unsubscribe means the current
 * branch's pull request, so "stop watching this one" never silences every other PR.
 */
async function stopWholeRepo(args: Args, ctx: Context): Promise<ToolResult> {
  if (args.pr !== undefined) return err("Pass pr or whole_repo: true, not both.");
  const repo = (args.repo as string | undefined) ?? (await ctx.readScope()).repo;
  if (!repo) return err("Pass repo with whole_repo: true, or all: true.");
  const note = (await muteBranchPr(ctx, repo)) + endScopes(ctx, repo);
  const count = ctx.subs.remove(repo);
  record(ctx, repo, null, count);
  return { text: `Stopped watching ${count} pull request(s) of ${repo}.${note}` };
}

/**
 * The current branch's pull request, as subscribe takes it, or the error answer. One already watched for this branch
 * is found without asking GitHub; otherwise GitHub is asked, as subscribe does.
 */
async function branchPull(args: Args, ctx: Context): Promise<Pull | ToolResult> {
  const scope = await ctx.readScope();
  const repo = (args.repo as string | undefined) ?? scope.repo;
  const watched =
    repo && scope.branch && scope.repo?.toLowerCase() === repo.toLowerCase()
      ? ctx.subs
          .list()
          .find(
            (e) =>
              e.repo.toLowerCase() === repo.toLowerCase() && (e.source === "auto" || e.last?.headRef === scope.branch),
          )
      : undefined;
  if (watched) return { repo: watched.repo, pr: watched.pr };
  const t = await resolveTarget(ctx, args);
  if (!t.ok)
    return err(
      `${t.text} To stop every pull request of a repository, pass whole_repo: true; to stop everything, all: true.`,
    );
  return { repo: t.repo, pr: t.pr };
}

/** The one pull request a call stops: the one it names, else the current branch's. Or the error answer. */
async function pullToStop(args: Args, ctx: Context): Promise<Pull | ToolResult> {
  if (args.pr === undefined) return branchPull(args, ctx);
  const repo = (args.repo as string | undefined) ?? (await ctx.readScope()).repo;
  if (!repo)
    return err("This session's folder has no GitHub origin remote: pass repo (owner/name) with pr, or all: true.");
  return { repo, pr: args.pr as number };
}

/** What an unsubscribe call does. */
export async function handle(args: Args, ctx: Context): Promise<ToolResult> {
  if (args.scope !== undefined) return endNamedScope(args, ctx);
  if (args.all === true) return stopAll(ctx);
  if (args.repo !== undefined && !isRepoName(args.repo)) return err("repo must be owner/name.");
  if (args.pr !== undefined && !isPrNumber(args.pr)) return err("pr must be a positive whole number.");
  if (args.whole_repo === true) return stopWholeRepo(args, ctx);
  const stopping = await pullToStop(args, ctx);
  if ("text" in stopping) return stopping;
  const note = covered(ctx, stopping.repo)
    ? muteUnderScope(ctx, stopping.repo, stopping.pr)
    : await muteBranchPr(ctx, stopping.repo, stopping.pr);
  const count = ctx.subs.remove(stopping.repo, stopping.pr);
  record(ctx, stopping.repo, stopping.pr, count);
  return {
    text: count
      ? `Stopped watching ${stopping.repo} PR #${stopping.pr}.${note}`
      : `${stopping.repo} PR #${stopping.pr} was not watched.${note}`,
  };
}
