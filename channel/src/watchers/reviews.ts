/**
 * Each watched open PR whose subscription wants a review kind: one GraphQL read about once a minute (reviews.ts).
 * GraphQL's budget is its own, so its own reading decides the back-off and the pause.
 */
import { ratePressure } from "../cadence.ts";
import type { EventKind } from "../events/registry.ts";
import type { PollerContext } from "../poller/context.ts";
import type { Watcher } from "../poller/part.ts";
import { type ReviewState, reviewChanges } from "../reviews.ts";
import { type Entry, wants } from "../subscriptions.ts";

const REVIEW_KINDS: EventKind[] = [
  "pr.approved",
  "pr.changes_requested",
  "pr.review_thread_added",
  "pr.review_thread_resolved",
  "pr.ready_to_merge",
];

/** The last review reading of one PR (null until the first) and when to read again. */
interface Reading {
  readonly state: ReviewState | null;
  readonly next: number;
}

/** Per watched PR: its reading. */
type Readings = Map<string, Reading>;

/** Reads one PR's reviews and sends what changed. False: GitHub gave no usable login, and the tick ends. */
async function read(ctx: PollerContext, reviews: Readings, entry: Entry, stretch: number): Promise<boolean> {
  const { gh, subs, now } = ctx;
  const everyMs = ctx.every.reviewEveryMs;
  const seen = reviews.get(entry.key);
  const r = await gh.reviewState(entry.repo, entry.pr, everyMs);
  if (r.kind === "auth") {
    await ctx.problem(r.auth);
    return false;
  }
  if (r.kind !== "ok") {
    if (r.kind === "retry")
      ctx.events.write("api_error", {
        repo: entry.repo,
        pr: entry.pr,
        result: "retry",
        reason: r.reason,
        api: "graphql",
      });
    reviews.set(entry.key, {
      state: seen?.state ?? null,
      next: now() + Math.max(everyMs, r.kind === "retry" ? (r.afterMs ?? 0) : 0),
    });
    return true;
  }
  const live = subs.get(entry.repo, entry.pr);
  if (!live?.last) return true;
  const settled = ctx.looks.settled(entry.key, live.last);
  const { changes, keep } = reviewChanges(seen?.state ?? null, r.value, live.last, settled);
  reviews.set(entry.key, { state: keep, next: now() + everyMs * stretch });
  for (const change of changes) await ctx.send(await ctx.message(change), change, wants(live, change.kind));
  return true;
}

async function tick(ctx: PollerContext, reviews: Readings): Promise<void> {
  const p = ratePressure(ctx.gh.graphqlRemaining, ctx.gh.graphqlLimit);
  if (p.pause) return;
  for (const entry of ctx.subs.list()) {
    if (ctx.signal.aborted) return;
    if (entry.last?.state !== "open" || !REVIEW_KINDS.some((k) => wants(entry, k))) continue;
    const seen = reviews.get(entry.key);
    if (seen && ctx.now() < seen.next) continue;
    if (!(await read(ctx, reviews, entry, p.stretch))) return;
  }
}

/** The watcher of review state. */
export function create(ctx: PollerContext): Watcher {
  const reviews: Readings = new Map();
  return {
    tick: () => tick(ctx, reviews),
    forget: (watched) => {
      for (const key of reviews.keys()) if (!watched.has(key)) reviews.delete(key);
    },
    size: () => ({ reviews: reviews.size }),
  };
}
