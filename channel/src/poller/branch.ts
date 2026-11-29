/**
 * The session's own branch: its pull request is watched without being asked (autoSubscribe `pr`) when the signed-in
 * login opened it, and the watch follows a `git switch`.
 *
 * The branch's PR is looked for only while none is watched: every minute for five minutes after a branch change,
 * then every five. It is one in the clone's own repository or, in a fork, one on the parent repository whose head
 * is the clone's (forks.ts).
 */
import { type BranchPull, findBranchPull } from "../forks.ts";
import type { ChannelMessage } from "../format.ts";
import type { GitScope } from "../git.ts";
import { log } from "../log.ts";
import { AUTO_EVENTS, type Entry } from "../subscriptions.ts";
import type { PollerContext } from "./context.ts";
import type { Part } from "./part.ts";

/** After the branch changes, its pull request is looked for at the faster pace for this long. */
const FIND_BRANCH_PR_FAST_MS = 5 * 60_000;

/** The most pull requests found to be somebody else's that one session remembers. */
export const NOT_YOURS_KEPT = 50;

/**
 * Said once for a pull request found for the session's branch that somebody else opened. It is not watched unless
 * named, because another person's pull request carries their text into the session. The notice holds the
 * repository's name and the number, nothing GitHub sent.
 */
function notYoursNotice(repo: string, pr: number): ChannelMessage {
  return {
    content:
      `The open pull request for this branch, ${repo} PR #${pr}, was not opened by the signed-in GitHub login, so the channel does not watch it: ` +
      "only your own pull requests are watched unless one is named. Tell the user in one line that it is not watched. " +
      `Watch it only if the user asks: call subscribe with repo: "${repo}" and pr: ${pr}.`,
    meta: { kind: "channel_pr_not_yours", repo, pr: String(pr) },
  };
}

interface State {
  /** The `repo@branch` last logged, and the one the branch's PR is being looked for on. */
  lastScope: string;
  findLabel: string;
  /** When the branch last changed, and when its PR was last looked for, in ms. */
  findSince: number;
  foundAt: number;
  /**
   * The pull requests found for the session's branch that somebody else opened: never watched automatically, and
   * said once each (notYoursNotice). At most NOT_YOURS_KEPT, the oldest forgotten first.
   */
  readonly notYours: Set<string>;
}

/** The automatic watch of the branch's pull request. */
export interface Branch extends Part {
  /** One pass, on the folder's scope as just read. False: GitHub gave no usable login, and the pass ends. */
  tick(scope: GitScope | null): Promise<boolean>;
}

/** What `find` answers: the key of the branch's watched PR, null for none, or one of these two. */
const KEEP = "keep";
const STOP = "stop";

/**
 * Whether the signed-in login opened a pull request found for the branch. "unknown" (GitHub does not say who is
 * signed in, or does not show the pull request) is not a yes and not a no. A pull request with no author is not
 * the login's.
 */
async function openedByMe(ctx: PollerContext, repo: string, pr: number): Promise<"yes" | "no" | "unknown"> {
  const login = await ctx.gh.viewerLogin();
  const me = login.kind === "ok" && login.value ? login.value.toLowerCase() : null;
  if (me === null) return "unknown";
  const pull = await ctx.gh.getPull(repo, pr);
  if (pull.kind !== "ok") return "unknown";
  return (pull.value.author ?? "").toLowerCase() === me ? "yes" : "no";
}

/** Logs a new `repo@branch`, and starts the faster search when the branch has changed. */
function noteBranch(ctx: PollerContext, state: State, label: string): void {
  if (label !== state.lastScope) {
    log(`session folder is on ${label}`);
    state.lastScope = label;
  }
  if (label === state.findLabel) return;
  // A branch change ends the mute an unsubscribed automatic watch left: the new branch's PR is news again.
  if (state.findLabel) ctx.subs.mutes.endBranchMutes();
  state.findLabel = label;
  state.findSince = ctx.now();
  state.foundAt = Number.NEGATIVE_INFINITY;
}

/** Remembers a pull request as somebody else's, and says so once unless a scope already holds it. */
async function skipNotMine(ctx: PollerContext, state: State, f: BranchPull, held: boolean): Promise<void> {
  const { notYours } = state;
  const key = `${f.repo.toLowerCase()}#${f.pr}`;
  if (notYours.has(key)) return;
  notYours.add(key);
  for (const oldest of notYours) {
    if (notYours.size <= NOT_YOURS_KEPT) break;
    notYours.delete(oldest);
  }
  ctx.events.write("auto_skipped", { repo: f.repo, pr: f.pr, reason: "not_mine" });
  // One an explicit scope already holds is watched because the user asked for everybody's: nothing to say.
  if (!held) await ctx.send(notYoursNotice(f.repo, f.pr), null);
}

/**
 * Watches the pull request found for the branch when it is the user's own. The branch can be a colleague's
 * (`gh pr checkout`), and their pull request carries their text into the session. One already watched because it was
 * asked for stays as it is. Any other is watched only when the signed-in login opened it.
 */
async function watchFound(ctx: PollerContext, state: State, f: BranchPull): Promise<string | null> {
  const { subs } = ctx;
  const key = `${f.repo.toLowerCase()}#${f.pr}`;
  const existing = subs.get(f.repo, f.pr);
  const settled = existing !== undefined && existing.source !== "scope";
  const mine = settled ? "yes" : state.notYours.has(key) ? "no" : await openedByMe(ctx, f.repo, f.pr);
  if (mine === "yes") {
    const current = subs.add({ repo: f.repo, pr: f.pr, source: "auto" }).key;
    if (!existing) ctx.events.write("subscribe", { repo: f.repo, pr: f.pr, source: "auto", events: [...AUTO_EVENTS] });
    return current;
  }
  if (mine === "unknown") return KEEP; // not a yes and not a no: decided again at the next look for the branch's PR
  await skipNotMine(ctx, state, f, existing !== undefined);
  return null;
}

/** The branch's PR: its key once watched, null when there is none to watch, KEEP to leave things as they are. */
async function find(
  ctx: PollerContext,
  state: State,
  scope: GitScope,
  branch: string,
  branchPr: (e: Entry) => boolean,
): Promise<string | null> {
  const { gh, subs, now, pressure, lookEvery } = ctx;
  const watched = subs.list().some((e) => e.source === "auto" && e.last?.state === "open" && branchPr(e));
  const findEvery =
    now() - state.findSince < FIND_BRANCH_PR_FAST_MS ? lookEvery("pending", 0, 0) : lookEvery("finished", 0, 99);
  if (!scope.repo) return null;
  if (watched || pressure().pause || now() - state.foundAt < findEvery * pressure().stretch) return KEEP;
  state.foundAt = now();
  // In a fork: on the repository it was forked from first, then here (forks.ts).
  const found = await findBranchPull(gh, { repo: scope.repo, branch, upstream: scope.upstream }, ctx.parents);
  if (found.kind === "auth") {
    await ctx.problem(found.auth);
    return STOP;
  }
  if (found.kind !== "ok") return KEEP; // GitHub did not answer: leave the automatic subscription as it is
  if (found.value === null) return null;
  // Muted in this session (the mute tool, or unsubscribed): never added back.
  if (subs.mutes.mutesPr(found.value.repo, found.value.pr)) return null;
  return watchFound(ctx, state, found.value);
}

async function tick(ctx: PollerContext, state: State, scope: GitScope | null): Promise<boolean> {
  // No branch is no change: git answers none mid-rebase and nothing at all when it times out. Taking either for a
  // branch switch would end the branch's mutes, unwatch its pull request and drop a held all done.
  if (ctx.config.autoSubscribe !== "pr" || !scope?.branch) return true;
  noteBranch(ctx, state, `${scope.repo ?? "(no GitHub remote)"}@${scope.branch}`);
  const repo = scope.repo?.toLowerCase();
  const branchPr = (e: Entry) =>
    e.last?.headRef === scope.branch && (e.repo.toLowerCase() === repo || e.last.headRepo?.toLowerCase() === repo);
  const current = await find(ctx, state, scope, scope.branch, branchPr);
  if (current === STOP) return false;
  if (current === KEEP) return true;
  for (const e of ctx.subs.list()) {
    if (e.source !== "auto" || e.key === current) continue;
    // No open PR for this branch any more, but this entry is the branch's PR: it has just merged or closed.
    // It is kept for this pass so the merge is reported. The poll below ends it.
    const sameBranch = current === null && branchPr(e);
    if (!sameBranch) ctx.unsubscribe(e, "branch_switch");
  }
  return true;
}

/** The automatic watch of the branch's pull request. It keeps nothing per watched PR, so `forget` drops nothing. */
export function createBranch(ctx: PollerContext): Branch {
  const state: State = {
    lastScope: "",
    findLabel: "",
    findSince: 0,
    foundAt: Number.NEGATIVE_INFINITY,
    notYours: new Set(),
  };
  return {
    tick: (scope) => tick(ctx, state, scope),
    forget: () => undefined,
    size: () => ({ notYours: state.notYours.size }),
  };
}
