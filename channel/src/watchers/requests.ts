/** This login's review requests (requests.ts), when on: one shared GraphQL search every few minutes. */
import { ratePressure } from "../cadence.ts";
import type { ApiResult } from "../github/types.ts";
import type { PollerContext } from "../poller/context.ts";
import { FRESH_MARGIN_MS } from "../poller/limits.ts";
import type { Watcher } from "../poller/part.ts";
import { type RequestsSeen, requestChanges, requestMessage } from "../requests.ts";
import { safeLink } from "../sanitize.ts";

type Failed = Exclude<ApiResult<unknown>, { kind: "ok" } | { kind: "auth" }>;

interface State {
  /** The requests already said, null until the first reading. */
  seen: RequestsSeen | null;
  /** When the search is next made, in ms. */
  next: number;
}

/** A search that was not answered: recorded, and made again no sooner than GitHub asks. */
function searchFailed(ctx: PollerContext, state: State, r: Failed): void {
  let waitMs = 0;
  if (r.kind === "retry") {
    ctx.events.write("api_error", { result: "retry", reason: r.reason, api: "graphql", what: "review_requests" });
    waitMs = r.afterMs ?? 0;
  }
  state.next = ctx.now() + Math.max(ctx.every.requestsEveryMs, waitMs);
}

async function tick(ctx: PollerContext, state: State): Promise<void> {
  const { gh, now } = ctx;
  const everyMs = ctx.every.requestsEveryMs;
  if (!ctx.config.reviewRequests || now() < state.next) return;
  const p = ratePressure(gh.graphqlRemaining, gh.graphqlLimit);
  if (p.pause) return;
  const r = await gh.reviewRequests(everyMs > 0 ? everyMs - FRESH_MARGIN_MS : 0);
  if (r.kind === "auth") return ctx.problem(r.auth);
  if (r.kind !== "ok") return searchFailed(ctx, state, r);
  const { fresh, keep } = requestChanges(state.seen, r.value, now());
  state.seen = keep;
  state.next = now() + everyMs * p.stretch;
  for (const q of fresh) {
    const at = Date.parse(q.at);
    await ctx.send(requestMessage(q), null, true, undefined, {
      review_url: safeLink(q.url) || null,
      github_at: q.at || null,
      latency_ms: Number.isFinite(at) ? Math.max(0, now() - at) : null,
    });
  }
}

/** The watcher of review requests. It keeps nothing per watched pull request, so `forget` drops nothing. */
export function create(ctx: PollerContext): Watcher {
  const state: State = { seen: null, next: 0 };
  return {
    tick: () => tick(ctx, state),
    forget: () => undefined,
    size: () => ({ requestIds: state.seen?.ids.size ?? 0 }),
  };
}
