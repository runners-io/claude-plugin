/**
 * One look at a watched pull request: reads its state (reusing the runs of a settled one), turns the state kept and
 * the state read into the changes to send, sends them in order, and decides when it is looked at next.
 */
import { phaseOf, RUNS_EVERY_MS } from "../cadence.ts";
import type { Snapshot } from "../events/types.ts";
import { type ChannelMessage, describe, REPLY } from "../format.ts";
import type { GitScope } from "../git.ts";
import type { GitHubClient } from "../github/client.ts";
import type { Retry } from "../github/types.ts";
import { log } from "../log.ts";
import { fetchSnapshot } from "../read-snapshot.ts";
import { allDoneChange, type Change, carry, diff, needsAttention } from "../state.ts";
import { type Entry, wants } from "../subscriptions.ts";
import type { PollerContext } from "./context.ts";
import type { Handovers } from "./handovers.ts";
import type { Look } from "./looks.ts";
import type { Part, Watcher } from "./part.ts";

/** A PR that was visible is dropped only after this many "not found" answers in a row: one can be transient. */
export const NOT_FOUND_LIMIT = 3;

/** What one pass of the loop knows while it runs. */
export interface Pass {
  /** The folder's repository and branch as read this pass; null when nothing needs them. */
  scope: GitScope | null;
  /** GitHub's own wait, from a rate-limited answer: a floor for this pass's sleep, never stretched. */
  retryMs: number;
}

/** The parts a look calls on. */
export interface LookParts {
  readonly jobs: Watcher<[entry: Entry, snap: Snapshot]>;
  readonly scope: { leftSince(key: string): number | undefined };
  readonly handovers: Pick<Handovers, "refusal">;
}

/** The looks at watched pull requests. */
export interface Snapshots extends Part {
  /** Looks at one pull request that is due. False: GitHub gave no usable login, and the pass looks at no more. */
  look(entry: Entry, pass: Pass): Promise<boolean>;
}

interface State {
  /**
   * The head commit each PR's ci.workflow_started was last sent for. A push starts many workflows, so one event is
   * sent per push and the rest are logged as collapsed.
   */
  readonly startedFor: Map<string, string>;
  /** Per PR: how many "not found" answers in a row (NOT_FOUND_LIMIT). */
  readonly misses: Map<string, number>;
}

/** One look's reading: the subscription as listed and as it stands now, the state read, and the look before it. */
interface Reading {
  readonly entry: Entry;
  readonly live: Entry;
  readonly snap: Snapshot;
  readonly was: Look | undefined;
  /** The snapshot whose runs stood in for a fresh read, or null when the runs were read. */
  readonly reuse: Snapshot | null;
}

function notVisible(e: Entry): ChannelMessage {
  return {
    content:
      `runners.io CI channel: GitHub no longer shows PR #${e.pr} in ${e.repo} to this GitHub login, so the channel stopped watching it. ` +
      "A private repository needs a gh login with the repo scope.",
    meta: { kind: "channel_pr_not_visible", repo: e.repo, pr: String(e.pr) },
  };
}

function currentState(s: Snapshot): ChannelMessage {
  return {
    content: `CI needs attention on the pull request for this branch. Tell the user what needs attention. ${REPLY}\n${describe(s)}`,
    meta: { kind: "ci.current_state", repo: s.repo, pr: String(s.pr) },
  };
}

async function withFailedJobs(gh: GitHubClient, change: Change): Promise<Change> {
  if (change.kind !== "ci.workflow_failed" || !change.run) return change;
  const jobs = await gh.failedJobs(change.snapshot.repo, change.run.id);
  return jobs.kind === "ok" ? { ...change, failedJobs: jobs.value } : change;
}

/** GitHub asked for a wait: recorded, and the pass sleeps at least that long. */
function retryLater(ctx: PollerContext, entry: Entry, r: Retry, pass: Pass): void {
  log(`GitHub: ${r.reason}`);
  ctx.events.write("api_error", {
    repo: entry.repo,
    pr: entry.pr,
    result: "retry",
    reason: r.reason,
    after_ms: r.afterMs ?? null,
  });
  if (r.afterMs) pass.retryMs = Math.max(pass.retryMs, r.afterMs);
}

/** GitHub does not show the PR: after NOT_FOUND_LIMIT answers in a row it is no longer watched, and that is said. */
async function notFound(ctx: PollerContext, state: State, entry: Entry): Promise<void> {
  const missed = (state.misses.get(entry.key) ?? 0) + 1;
  state.misses.set(entry.key, missed);
  ctx.events.write("api_error", { repo: entry.repo, pr: entry.pr, result: "not_found", misses: missed });
  if (missed < NOT_FOUND_LIMIT) return;
  state.misses.delete(entry.key);
  const live = ctx.subs.get(entry.repo, entry.pr);
  if (!live) return;
  // A URL the hook lifted from tool output that GitHub has never shown is not a PR this session lost: a fixture
  // or a plan can name a number that does not exist. It is dropped without a notice.
  if (live.source === "hook" && live.last === null) return ctx.unsubscribe(live, "hook_not_found");
  ctx.unsubscribe(live, "not_visible");
  await ctx.send(notVisible(live), null);
}

/**
 * Whether the PR's head is in the session's own repository and moved while the PR stayed open: one in the
 * repository, or a fork's on the repository it was forked from.
 */
function ownHeadMoved(prev: Snapshot | null, snap: Snapshot, repo: string, scope: GitScope | null): boolean {
  return Boolean(
    prev?.state === "open" &&
      snap.state === "open" &&
      snap.headSha &&
      snap.headSha !== prev.headSha &&
      scope?.repo &&
      (scope.repo.toLowerCase() === repo.toLowerCase() || scope.repo.toLowerCase() === snap.headRepo?.toLowerCase()),
  );
}

/**
 * The changes from the state kept to the state read. A new head that is not in the session's own history was pushed
 * by someone else, and is said first.
 */
async function changesOf(ctx: PollerContext, r: Reading, scope: GitScope | null): Promise<Change[]> {
  const { live, snap } = r;
  const changes = diff(live.last, snap);
  const { inOwnHistory } = ctx.deps;
  if (
    inOwnHistory &&
    ownHeadMoved(live.last, snap, r.entry.repo, scope) &&
    (await inOwnHistory(snap.headSha)) === false
  ) {
    changes.unshift({ kind: "pr.head_moved", snapshot: snap, ...(snap.updatedAt ? { at: snap.updatedAt } : {}) });
  }
  return changes;
}

/** A held all-done with no new one made: dropped when it no longer stands, said once the head has had its window. */
function releaseHeld(held: Map<string, string>, key: string, snap: Snapshot, changes: Change[], early: boolean) {
  const unfinished =
    snap.state !== "open" || held.get(key) !== snap.headSha || snap.runs.some((r) => r.status !== "completed");
  if (unfinished) held.delete(key);
  else if (!early) {
    held.delete(key);
    const all = allDoneChange(snap);
    if (all) changes.push(all);
  }
}

/**
 * All done is never early: a slow workflow can register after a fast one has finished. The event is held until the
 * head has been watched for allDoneHoldMs, then re-made from the snapshot. It is dropped if a run is unfinished
 * meanwhile (its finish makes a new one) or the head moves.
 */
function holdAllDone(ctx: PollerContext, key: string, snap: Snapshot, changes: Change[], headSeenAt: number): void {
  const { held } = ctx.looks;
  const at = changes.findIndex((c) => c.kind === "ci.run_all_done");
  const early = ctx.now() - ctx.looks.holdFrom(headSeenAt, snap) < ctx.every.allDoneHoldMs;
  if (at >= 0 && early) {
    changes.splice(at, 1);
    held.set(key, snap.headSha);
  } else if (at >= 0) {
    held.delete(key);
  } else if (held.has(key)) {
    releaseHeld(held, key, snap, changes, early);
  }
}

/** Sends a look's changes in order: one ci.workflow_started a push, and a failure with its failed jobs' names. */
async function sendChanges(ctx: PollerContext, state: State, r: Reading, changes: readonly Change[]): Promise<void> {
  const { entry, live, snap } = r;
  const starts = changes.filter((c) => c.kind === "ci.workflow_started");
  const startKey = `${entry.repo.toLowerCase()}#${entry.pr}`;
  const startedAlready = state.startedFor.get(startKey) === snap.headSha;
  if (starts.length) state.startedFor.set(startKey, snap.headSha);
  for (let change of changes) {
    if (change.kind === "ci.workflow_started") {
      if (startedAlready || change !== starts[0]) {
        await ctx.send(await ctx.message(change), change, false, "collapsed");
        continue;
      }
      change = { ...change, workflows: starts.length };
    }
    if (!wants(live, change.kind)) {
      await ctx.send(await ctx.message(change), change, false);
      continue;
    }
    const full = ctx.atJobFloor() ? change : await withFailedJobs(ctx.gh, change);
    await ctx.send(await ctx.message(full), full);
  }
}

/** Keeps when the PR is looked at next, from the phase its CI is in and how quiet it has been. */
function schedule(ctx: PollerContext, r: Reading, quietLook: boolean, headSeenAt: number): void {
  const { entry, snap, was, reuse } = r;
  const t = ctx.now();
  // A held all done keeps the PR pending: looked at every minute, its runs read fresh, until it is said.
  const phase = ctx.looks.held.has(entry.key) ? "pending" : phaseOf(snap, headSeenAt, t);
  const quiet = quietLook && was?.phase === "finished" && phase === "finished" ? was.quiet + 1 : 0;
  const runsReadAt = was && reuse !== null && snap.runs === reuse.runs ? was.runsReadAt : t;
  const pollMs = ctx.config.pollSeconds * 1000;
  // After the session's own push, every pass for OWN_PUSH_FAST_MS, whatever the phase.
  const every =
    (ctx.looks.fastUntil.get(entry.key) ?? 0) > t
      ? Math.min(pollMs, ctx.lookEvery(phase, pollMs, quiet))
      : ctx.lookEvery(phase, pollMs, quiet);
  ctx.looks.at.set(entry.key, {
    next: t + every * ctx.pressure().stretch,
    quiet,
    phase,
    headSha: snap.headSha,
    headSeenAt,
    runsReadAt,
  });
}

/** Ends the watch of a PR that merged or closed, or that a scope held past its place on the open list. */
function endIfOver(ctx: PollerContext, parts: LookParts, live: Entry, snap: Snapshot): void {
  if (snap.state !== "open") {
    ctx.unsubscribe(live, snap.state);
    return;
  }
  // Gone from its scope's open list, and GitHub still calls it open after the wait: past the list's first page.
  const leftAt = live.source === "scope" ? parts.scope.leftSince(live.key) : undefined;
  if (leftAt !== undefined && ctx.now() - leftAt >= ctx.every.scopeLeaveMs) ctx.unsubscribe(live, "scope_left");
}

/** What a look does with the state it read. */
async function report(ctx: PollerContext, state: State, parts: LookParts, r: Reading, pass: Pass): Promise<void> {
  const { entry, live, snap, was } = r;
  const first = live.last === null;
  const changes = await changesOf(ctx, r, pass.scope);
  const headSeenAt = was && was.headSha === snap.headSha ? was.headSeenAt : ctx.now();
  holdAllDone(ctx, entry.key, snap, changes, headSeenAt);
  await sendChanges(ctx, state, r, changes);
  if (snap.state === "open") await parts.jobs.tick(live, snap);
  if (first && live.source === "auto" && needsAttention(snap)) await ctx.send(currentState(snap), null);
  schedule(ctx, r, changes.length === 0, headSeenAt);
  live.last = carry(live.last, snap);
  endIfOver(ctx, parts, live, snap);
}

async function look(ctx: PollerContext, state: State, parts: LookParts, entry: Entry, pass: Pass): Promise<boolean> {
  const was = ctx.looks.at.get(entry.key);
  const reuse = was?.phase === "finished" && ctx.now() - was.runsReadAt < RUNS_EVERY_MS ? entry.last : null;
  const r = await fetchSnapshot(ctx.gh, entry.repo, entry.pr, reuse);
  if (r.kind === "auth") {
    await ctx.problem(r.auth);
    return false;
  }
  if (r.kind === "retry") {
    retryLater(ctx, entry, r, pass);
    return true;
  }
  if (r.kind === "not_found") {
    await notFound(ctx, state, entry);
    return true;
  }
  ctx.loginWorks();
  state.misses.delete(entry.key);
  const live = ctx.subs.get(entry.repo, entry.pr);
  if (!live) return true; // unsubscribed while GitHub was being asked
  const refused = await parts.handovers.refusal(live, r.value);
  if (refused) ctx.unsubscribe(live, refused);
  else await report(ctx, state, parts, { entry, live, snap: r.value, was, reuse }, pass);
  return true;
}

function forget(state: State, watched: ReadonlySet<string>): void {
  const perPr: Map<string, unknown>[] = [state.startedFor, state.misses];
  for (const map of perPr) for (const key of map.keys()) if (!watched.has(key)) map.delete(key);
}

/** The looks of one session, with no pull request looked at yet. */
export function createSnapshots(ctx: PollerContext, parts: LookParts): Snapshots {
  const state: State = {
    startedFor: new Map(),
    misses: new Map(),
  };
  return {
    look: (entry, pass) => look(ctx, state, parts, entry, pass),
    forget: (watched) => {
      forget(state, watched);
    },
    size: () => ({
      startedFor: state.startedFor.size,
      misses: state.misses.size,
    }),
  };
}
