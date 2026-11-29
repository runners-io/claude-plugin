/**
 * The pass and its cadence: every `pollSeconds`, in a fixed order, the branch's pull request is found, each watched
 * pull request that is due is looked at, and the watchers take their turn. Then the loop sleeps, longer as GitHub's
 * rate limit runs low, in pieces of a heartbeat so a waiting session can be told from a stopped one.
 */
import { passSleepMs } from "../cadence.ts";
import { scopeMessage } from "../format.ts";
import { log } from "../log.ts";
import type { Entry } from "../subscriptions.ts";
import type { Branch } from "./branch.ts";
import type { PollerContext } from "./context.ts";
import type { Handovers } from "./handovers.ts";
import type { Watcher } from "./part.ts";
import type { Pushes } from "./pushes.ts";
import type { Pass, Snapshots } from "./snapshot.ts";

/** A long wait is slept in pieces of a heartbeat, and never in pieces shorter than this. */
const MIN_SLEEP_PIECE_MS = 1000;

/** What a pass runs, in the order it runs them. */
export interface LoopParts {
  readonly branch: Branch;
  readonly pushes: Pushes;
  readonly handovers: Handovers;
  readonly scope: Watcher;
  readonly snapshots: Snapshots;
  readonly bases: Watcher;
  readonly reviews: Watcher;
  readonly requests: Watcher;
}

interface State {
  rateLevel: "normal" | "slowed" | "paused";
  /** When the event log last got a heartbeat, in ms. */
  lastBeat: number;
  /** Whether the missing repo scope has been said. */
  saidScope: boolean;
}

function realSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** How many times longer than a plain interval things wait: four below the rate floor, or the back-off if more. */
function backOff(ctx: PollerContext): number {
  const { gh } = ctx;
  const belowFloor = gh.rateRemaining !== null && gh.rateRemaining < ctx.config.rateFloor;
  return Math.max(belowFloor ? 4 : 1, ctx.pressure().stretch);
}

/** Logs and records a change of the rate limit's back-off level. */
function noteRateLevel(ctx: PollerContext, state: State): void {
  const { gh } = ctx;
  const p = ctx.pressure();
  const level = p.pause ? "paused" : p.stretch > 1 ? "slowed" : "normal";
  if (level === state.rateLevel) return;
  if (state.rateLevel !== "normal" || level !== "normal") {
    log(`GitHub rate limit: ${gh.rateRemaining} of ${gh.rateLimit} left, reads ${level}`);
    // Why the level changed: below RATE_SLOW left ("low"), a reading back above it ("recovered"), or the reading
    // went void at x-ratelimit-reset ("reset"), when remaining is null until the next answer.
    const reason = level !== "normal" ? "low" : gh.rateRemaining === null ? "reset" : "recovered";
    ctx.events.write("rate_backoff", {
      level,
      reason,
      remaining: gh.rateRemaining,
      limit: gh.rateLimit,
      stretch: p.stretch,
    });
  }
  state.rateLevel = level;
}

function beat(ctx: PollerContext, state: State, waitingMs?: number): void {
  const { gh, subs } = ctx;
  state.lastBeat = ctx.now();
  ctx.events.write("heartbeat", {
    subscriptions: subs.list().length,
    watching: subs.list().map((e) => `${e.repo}#${e.pr}`),
    rate_remaining: gh.rateRemaining,
    rate_limit: gh.rateLimit,
    graphql_remaining: gh.graphqlRemaining,
    requests: { ...gh.requests },
    ...(waitingMs !== undefined ? { waiting_ms: Math.round(waitingMs) } : {}),
  });
}

/** Whether a watched PR is looked at this pass. */
function due(ctx: PollerContext, entry: Entry): boolean {
  const look = ctx.looks.at.get(entry.key);
  if (look && ctx.now() < look.next) return false;
  // Paused: a PR with nothing running waits for the limit to refill; one whose CI runs is still read.
  if (look && look.phase === "finished" && ctx.pressure().pause) return false;
  return true;
}

async function lookAtDue(ctx: PollerContext, parts: LoopParts, pass: Pass): Promise<void> {
  for (const entry of ctx.subs.list()) {
    if (ctx.signal.aborted) break;
    if (!due(ctx, entry)) continue;
    if (!(await parts.snapshots.look(entry, pass))) break;
  }
}

/** Says once that the gh login has no repo scope. */
async function sayNoRepoScope(ctx: PollerContext, state: State): Promise<void> {
  const { gh } = ctx;
  if (state.saidScope || gh.scopes === null || gh.scopes.includes("repo")) return;
  state.saidScope = true;
  log("the gh login has no repo scope");
  ctx.events.write("problem", { kind: "no_repo_scope" });
  await ctx.send(scopeMessage(), null);
}

/** One pass. False: GitHub gave no usable login, which was said, and the loop waits one plain interval. */
async function runPass(ctx: PollerContext, parts: LoopParts, state: State, pass: Pass): Promise<boolean> {
  const { deps } = ctx;
  const auth = await ctx.gh.login();
  if (auth.kind !== "ok") {
    await ctx.problem(auth);
    return false;
  }
  pass.scope = ctx.config.autoSubscribe === "pr" || deps.inOwnHistory ? await deps.readScope() : null;
  if (!(await parts.branch.tick(pass.scope))) return false;
  await parts.pushes.tick(pass.scope);
  parts.handovers.take(pass.scope);
  await parts.scope.tick();
  ctx.forgetEnded();
  await lookAtDue(ctx, parts, pass);
  await parts.bases.tick();
  await parts.reviews.tick();
  await parts.requests.tick();
  await sayNoRepoScope(ctx, state);
  await ctx.outbox.resume();
  ctx.forgetEnded();
  if (ctx.now() - state.lastBeat >= ctx.every.heartbeatMs) beat(ctx, state);
  return true;
}

/**
 * Sleeps until the next pass. A long wait (a spent limit) is slept in heartbeat-sized pieces, with a heartbeat after
 * each, so a waiting session can be told from a stopped one.
 */
async function rest(ctx: PollerContext, state: State, sleep: typeof realSleep, waitMs: number, retryMs: number) {
  const { signal } = ctx;
  // The newest reading, this pass's answers included.
  const resetAt = ctx.gh.rateResetAt;
  let left = passSleepMs({
    pollMs: waitMs,
    factor: backOff(ctx),
    retryMs,
    msToReset: resetAt === null ? null : resetAt - ctx.now(),
  });
  while (left > 0 && !signal.aborted) {
    const piece = Math.min(left, Math.max(ctx.every.heartbeatMs, MIN_SLEEP_PIECE_MS));
    await sleep(piece, signal);
    left -= piece;
    if (left > 0 && !signal.aborted) beat(ctx, state, left);
  }
}

/** Runs passes until the context's signal aborts. */
export async function runLoop(ctx: PollerContext, parts: LoopParts): Promise<void> {
  const { signal } = ctx;
  const sleep = ctx.deps.sleep ?? realSleep;
  const state: State = { rateLevel: "normal", lastBeat: 0, saidScope: false };
  while (!signal.aborted) {
    const waitMs = ctx.config.pollSeconds * 1000;
    const pass: Pass = { scope: null, retryMs: 0 };
    // With other sessions on this machine (shared.ts), an answer younger than one interval is read from the
    // shared store instead of asking GitHub again, so N sessions cost what one does.
    ctx.gh.freshMs = waitMs * backOff(ctx);
    noteRateLevel(ctx, state);
    if (await runPass(ctx, parts, state, pass)) await rest(ctx, state, sleep, waitMs, pass.retryMs);
    else await sleep(waitMs, signal);
  }
}
