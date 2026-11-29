/**
 * The loop: every `pollSeconds`, look at each subscribed pull request on GitHub, push what changed, and keep the new
 * state.
 *
 * - The current branch's PR is watched without being asked (autoSubscribe `pr`) when the signed-in login opened it,
 *   and the watch follows a `git switch`. Claude adds others with the subscribe tool (tools/).
 * - A missing login is said once, and the loop keeps looking, so the channel starts when the user signs in.
 * - Rate limits: an unchanged resource costs nothing (ETags, github/transport.ts), and intervals stretch as the limit
 *   runs low.
 * - Each PR has its own cadence (cadence.ts).
 * - A repository scope (scopes.ts) is a list, not a second loop: each PR it covers is held as an ordinary
 *   subscription, source `scope`, within the session's cap.
 *
 * This module puts the parts together: the pass is poller/loop.ts, the send path poller/outbox.ts, one look at a
 * pull request poller/snapshot.ts, and each other thing watched has a module in watchers/.
 */

import { createBranch } from "./poller/branch.ts";
import { createContext, type PollerContext, type PollerDeps } from "./poller/context.ts";
import { createHandovers } from "./poller/handovers.ts";
import { runLoop } from "./poller/loop.ts";
import { createPushes } from "./poller/pushes.ts";
import { createSnapshots } from "./poller/snapshot.ts";
import * as bases from "./watchers/bases.ts";
import * as jobs from "./watchers/jobs.ts";
import * as requests from "./watchers/requests.ts";
import * as reviews from "./watchers/reviews.ts";
import * as scope from "./watchers/scope.ts";

/** The long-lived maps the `sizes` test seam reads, in the order it names them. */
const SIZES = [
  "startedFor",
  "sentAt",
  "misses",
  "looks",
  "fastUntil",
  "reviews",
  "jobsSeen",
  "hookSeenAt",
  "held",
  "leaving",
  "discovered",
  "notYours",
  "bases",
  "requestIds",
  "etagEntries",
];

function sizes(ctx: PollerContext): Record<string, number> {
  const all: Record<string, number> = { ...ctx.sizes(), etagEntries: ctx.gh.etagEntries };
  return Object.fromEntries(SIZES.map((name) => [name, all[name]]));
}

/** Runs the loop until `signal` aborts. */
export async function runPoller(deps: PollerDeps): Promise<void> {
  const ctx = createContext(deps);
  const handovers = createHandovers(ctx);
  const watchers = {
    scope: scope.create(ctx),
    jobs: jobs.create(ctx),
    bases: bases.create(ctx),
    reviews: reviews.create(ctx),
    requests: requests.create(ctx),
  };
  const parts = {
    ...watchers,
    branch: createBranch(ctx),
    pushes: createPushes(ctx),
    handovers,
    snapshots: createSnapshots(ctx, { jobs: watchers.jobs, scope: watchers.scope, handovers }),
  };
  for (const part of Object.values(parts)) ctx.keep(part);
  deps.sizes?.(() => sizes(ctx));
  await runLoop(ctx, parts);
}
