/**
 * How often each watched pull request is looked at. Most of an hour a PR has nothing running, so the pace follows
 * its phase:
 *
 * - running (a run is queued or in progress): every pass, the poll interval (20 s by default).
 * - pending (a run held for approval, a new head with no runs yet, or mergeability still computing): every minute.
 * - finished (all runs done, a PR with no CI, or a closed one): two minutes, half as long again after each look that
 *   finds nothing new, up to FINISHED_MAX_MS. Anything new puts it back to the start.
 *
 * A finished PR's runs are re-read only when the PR changed, or every RUNS_EVERY_MS. A user's own longer interval is
 * never shortened.
 */

import type { Snapshot } from "./events/types.ts";
import { FINISHED_MAX_MS } from "./rules.mjs";

/** What a watched pull request's CI is doing, which sets how often it is looked at. */
export type Phase = "running" | "pending" | "finished";

/** How often a pending PR is looked at, in ms. */
export const PENDING_MS = 60_000;
/** How often a finished PR is first looked at, in ms. It grows from here to FINISHED_MAX_MS. */
export const FINISHED_MS = 120_000;
/**
 * The longest a finished PR goes between looks, in ms, before rate pressure stretches it. It lives in rules.mjs
 * because scripts/event-log-summary.mjs reads it too, on a Node that cannot import this file.
 */
export { FINISHED_MAX_MS };
/** A head with no runs is pending for this many ms after it was first seen, then finished (a PR with no CI). */
export const PENDING_WINDOW_MS = 5 * 60_000;
/**
 * After the session's own push, its pull request is looked at at once and then every pass for this many ms, whatever
 * its phase. A settled PR would otherwise wait up to FINISHED_MAX_MS to see the push.
 */
export const OWN_PUSH_FAST_MS = 5 * 60_000;
/** A finished PR's runs are re-read at least this often, in ms, to catch a re-run (which does not change the PR). */
export const RUNS_EVERY_MS = 10 * 60_000;

const RUNNING = new Set(["queued", "in_progress"]);

/** The phase of a snapshot. `headSeenAt` is when this session first saw the head, in ms. */
export function phaseOf(s: Snapshot, headSeenAt: number, now: number): Phase {
  if (s.state !== "open") return "finished";
  if (s.runs.some((r) => RUNNING.has(r.status))) return "running";
  if (s.runs.some((r) => r.status !== "completed")) return "pending";
  if (s.mergeableState === "unknown") return "pending";
  if (s.runs.length === 0 && now - headSeenAt < PENDING_WINDOW_MS) return "pending";
  return "finished";
}

/** Ms until the next look. `quietLooks` is how many looks in a row at a finished PR found nothing new. */
export function lookEveryMs(phase: Phase, pollMs: number, quietLooks: number): number {
  if (phase === "running") return pollMs;
  if (phase === "pending") return Math.max(pollMs, PENDING_MS);
  return Math.max(pollMs, Math.min(FINISHED_MAX_MS, FINISHED_MS * 1.5 ** quietLooks));
}

/**
 * A watched open PR's reviews, threads and merge state are read this often, in ms. Each read is one GraphQL point,
 * from GraphQL's own budget.
 */
export const REVIEW_EVERY_MS = 60_000;

/**
 * With review requests on (requests.ts), this login's review requests are searched this often, in ms. Each search
 * is one GraphQL point, and its answer is shared by every session on the machine.
 */
export const REQUESTS_EVERY_MS = 180_000;

/**
 * A repository scope's list of open pull requests (scopes.ts) is read this often, in ms: one conditional request,
 * shared between sessions. It stretches with the rate back-off and waits out a pause, like a finished pull request.
 */
export const SCOPE_EVERY_MS = 60_000;
/**
 * A pull request a scope holds that left the open list is looked at every pass for this many ms, so its merge or
 * close is reported. One GitHub still calls open after that is past the list's first page, and is dropped.
 */
export const SCOPE_LEAVE_MS = 120_000;

/**
 * Below this share of the hourly rate limit left, every interval stretches in proportion. The limit belongs to the
 * GitHub login, which other sessions, gh and scripts share, so the channel gives way early.
 */
export const RATE_SLOW = 0.3;
/** At or below this share, only the reads a running CI needs go on: a finished PR, the base and the search pause. */
export const RATE_PAUSE = 0.15;
/** Slept past the moment GitHub names (a reset, a retry), so the next request lands after it, not on it. */
const AFTER_WAIT_MS = 1000;
/** The most any interval is multiplied by under rate pressure. */
const STRETCH_MAX = 8;
/**
 * At or below this many REST requests left, the reads that only add detail (a run's jobs, a failed job's annotations)
 * stop until GitHub's reset. That keeps the last requests for a PR whose CI runs, and for the user's own gh and tools.
 */
export const JOB_READS_FLOOR = 200;

/**
 * How hard to back off, from the newest `x-ratelimit-remaining` and `x-ratelimit-limit`. Below RATE_SLOW every
 * interval is multiplied by RATE_SLOW / share left, at most STRETCH_MAX. At RATE_PAUSE and below, `pause` is true.
 * An unknown limit is never guessed: it means no back-off.
 */
export function ratePressure(remaining: number | null, limit: number | null): { stretch: number; pause: boolean } {
  if (remaining === null || limit === null || !(limit > 0)) return { stretch: 1, pause: false };
  const share = Math.max(0, remaining) / limit;
  if (share >= RATE_SLOW) return { stretch: 1, pause: false };
  const stretch = Math.min(STRETCH_MAX, RATE_SLOW / Math.max(share, RATE_SLOW / STRETCH_MAX));
  return { stretch: Math.round(stretch * 1e6) / 1e6, pause: share <= RATE_PAUSE };
}

/**
 * How long one pass of the poller sleeps, in ms. The interval stretches by `factor` (the rate back-off), but never
 * past GitHub's reset plus a second, when the limit has refilled, and never below one plain interval. GitHub's own
 * wait (`retryMs`) is a floor and is never multiplied by the back-off.
 */
export function passSleepMs(p: { pollMs: number; factor: number; retryMs: number; msToReset: number | null }): number {
  let stretched = p.pollMs * p.factor;
  if (p.factor > 1 && p.msToReset !== null && p.msToReset >= 0)
    stretched = Math.min(stretched, Math.max(p.pollMs, p.msToReset + AFTER_WAIT_MS));
  return Math.max(stretched, p.retryMs > 0 ? p.retryMs + AFTER_WAIT_MS : 0);
}
