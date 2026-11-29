/** Reading a call's arguments: the repository and pull request it names, its event kinds, its mute and its scope. */
import { isRepoName } from "../../../lib/github-names.mjs";
import type { EventKind } from "../events/registry.ts";
import { type ForkParents, findBranchPull } from "../forks.ts";
import { setupText } from "../format.ts";
import { clean } from "../sanitize.ts";
import type { ScopeStore } from "../scopes.ts";
import { EVENT_KINDS, isEventKind } from "../state.ts";
import type { Mute } from "../subscriptions.ts";
import type { Context } from "./context.ts";

type Args = Record<string, unknown>;

/** Why an argument was refused, as the tool answers it. */
export type Refused = { ok: false; text: string };

const refuse = (text: string): Refused => ({ ok: false, text });

/** The repository and pull request a call is about, or why neither is known. */
export type Target = { ok: true; repo: string; pr: number } | Refused;

/** For a repository named outright: it is asked itself, and never about a parent. */
const NO_PARENTS: Pick<ForkParents, "parentOf"> = { parentOf: async () => null };

/** Repository names are compared as GitHub compares them: without regard to case. */
export const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Whether a value is a pull request number: a positive whole number. */
export const isPrNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/** The repository a call names, else this session's. `orPass` ends the refusal when the folder has no remote. */
async function namedRepo(ctx: Context, args: Args, orPass: string): Promise<{ ok: true; repo: string } | Refused> {
  if (args.repo !== undefined) {
    if (!isRepoName(args.repo)) return refuse("repo must be owner/name, for example acme/widgets.");
    return { ok: true, repo: args.repo };
  }
  const scope = await ctx.readScope();
  if (!scope.repo)
    return refuse(`This session's folder has no GitHub origin remote: pass repo (owner/name) ${orPass}.`);
  return { ok: true, repo: scope.repo };
}

/** The open pull request of the session's current branch in `repo`, or why it is not known. */
async function branchTarget(ctx: Context, args: Args, repo: string): Promise<Target> {
  const scope = await ctx.readScope();
  if (!scope.branch || !scope.repo || scope.repo.toLowerCase() !== repo.toLowerCase())
    return refuse(`Pass pr: there is no current branch of ${repo} in this session's folder to find it from.`);
  // With no repository named, the branch's pull request is found as the automatic watch finds it: in a fork, on the
  // repository it was forked from first (forks.ts). A repository named outright is the only one asked.
  const found =
    args.repo === undefined
      ? await findBranchPull(ctx.gh, { repo: scope.repo, branch: scope.branch, upstream: scope.upstream }, ctx.parents)
      : await findBranchPull(ctx.gh, { repo, branch: scope.branch }, NO_PARENTS);
  if (found.kind === "auth") return refuse(setupText(found.auth));
  if (found.kind !== "ok")
    return refuse(`Could not ask GitHub for the branch's pull request (${found.kind}); pass pr.`);
  // The local branch's name is chosen by whoever named it (a fetched fork's branch included), so it is cleaned.
  if (found.value === null)
    return refuse(`There is no open pull request for branch ${clean(scope.branch, 100)} in ${repo}: pass pr.`);
  return { ok: true, repo: found.value.repo, pr: found.value.pr };
}

/** The repository and pull request a call names, or the current branch's, or why neither is known. */
export async function resolveTarget(ctx: Context, args: Args): Promise<Target> {
  const named = await namedRepo(ctx, args, "and pr");
  if (!named.ok) return named;
  if (args.pr === undefined) return branchTarget(ctx, args, named.repo);
  if (!isPrNumber(args.pr)) return refuse("pr must be a positive whole number.");
  return { ok: true, repo: named.repo, pr: args.pr };
}

/** The event kinds a call names, "all" when omitted, or why they are not valid. */
export function parseEvents(raw: unknown): { ok: true; events: EventKind[] | "all" } | Refused {
  if (raw === undefined || raw === "all") return { ok: true, events: "all" };
  if (!Array.isArray(raw) || raw.length === 0)
    return refuse("events must be a non-empty list of event kinds, or omitted for all.");
  for (const e of raw) {
    if (!isEventKind(e))
      return refuse(`unknown event kind ${JSON.stringify(e)}. Known kinds: ${EVENT_KINDS.join(", ")}.`);
  }
  return { ok: true, events: [...new Set(raw as EventKind[])] };
}

/** The one pull request a mute names, or none. */
async function mutePull(ctx: Context, args: Args): Promise<{ ok: true; repo?: string; pr?: number } | Refused> {
  if (args.repo !== undefined && args.pr === undefined)
    return refuse("repo needs pr: a mute names one pull request, not a whole repository.");
  if (args.pr === undefined) return { ok: true };
  if (!isPrNumber(args.pr)) return refuse("pr must be a positive whole number.");
  const named = await namedRepo(ctx, args, "with pr");
  return named.ok ? { ok: true, repo: named.repo, pr: args.pr } : named;
}

/** The kinds a mute names, or none. */
function muteKinds(args: Args): { ok: true; kinds?: Set<EventKind> } | Refused {
  if (args.kinds === undefined) return { ok: true };
  const parsed = parseEvents(args.kinds);
  if (!parsed.ok || parsed.events === "all")
    return refuse(`kinds must be a non-empty list of event kinds.${parsed.ok ? "" : ` ${parsed.text}`}`);
  return { ok: true, kinds: new Set(parsed.events) };
}

/** The workflow a mute names, or none. The name is the repository's, so it is cleaned. */
function muteWorkflow(args: Args): { ok: true; workflow?: string } | Refused {
  if (args.workflow === undefined) return { ok: true };
  const workflow = typeof args.workflow === "string" ? clean(args.workflow) : "";
  if (!workflow) return refuse("workflow must be a workflow's name, as the events give it.");
  return { ok: true, workflow };
}

/** A mute from the tool's arguments, or why not. */
export async function parseMute(ctx: Context, args: Args): Promise<{ ok: true; mute: Mute } | Refused> {
  if (args.pr === undefined && args.kinds === undefined && args.workflow === undefined)
    return refuse("Name what to mute: repo and pr, kinds, both, or workflow.");
  const pull = await mutePull(ctx, args);
  if (!pull.ok) return pull;
  const kinds = muteKinds(args);
  if (!kinds.ok) return kinds;
  const named = muteWorkflow(args);
  if (!named.ok) return named;
  const { repo, pr } = pull;
  return {
    ok: true,
    mute: {
      ...(repo && pr ? { repo, pr } : {}),
      ...(kinds.kinds ? { kinds: kinds.kinds } : {}),
      ...(named.workflow ? { workflow: named.workflow } : {}),
    },
  };
}

const REPO_TEXT = "repo must be owner/name as GitHub allows it, for example acme/widgets.";

/** The repository a scope call names: `repo`, else this session's. */
export async function scopeRepo(ctx: Context, args: Args): Promise<{ ok: true; repo: string } | Refused> {
  if (args.repo !== undefined) return isRepoName(args.repo) ? { ok: true, repo: args.repo } : refuse(REPO_TEXT);
  const repo = (await ctx.readScope()).repo;
  if (!repo) return refuse("This session's folder has no GitHub origin remote: pass repo (owner/name).");
  return isRepoName(repo) ? { ok: true, repo } : refuse(REPO_TEXT);
}

/** The project's scope store, or why a scope argument is refused. Only a repository scope exists so far. */
export function scopeStore(ctx: Context, args: Args): { ok: true; store: ScopeStore } | Refused {
  if (args.scope !== "repo") return refuse('Only a repository scope (scope: "repo") is available.');
  if (!ctx.scopes) return refuse("Scopes are not available in this session.");
  return { ok: true, store: ctx.scopes };
}
