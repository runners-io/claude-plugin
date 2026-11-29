/**
 * The jobs of each run on a watched head that has not finished, when the subscription wants a job kind: one GET per
 * such run per look, a 304 when nothing changed. The PR's first look is a baseline (jobs.ts).
 */

import type { EventKind } from "../events/registry.ts";
import type { Snapshot } from "../events/types.ts";
import { type JobsSeen, jobChanges } from "../jobs.ts";
import type { PollerContext } from "../poller/context.ts";
import type { Watcher } from "../poller/part.ts";
import type { Change } from "../state.ts";
import { type Entry, wants } from "../subscriptions.ts";

const JOB_KINDS: EventKind[] = ["ci.job_failed", "ci.job_stuck_queued"];

/** Per watched PR: the jobs already reported failed or stuck (jobs.ts); absent until the PR's first look. */
type Seen = Map<string, JobsSeen>;

/** Sends one job's change, a wanted failure with its annotations. */
async function sendJob(ctx: PollerContext, entry: Entry, change: Change): Promise<void> {
  let full = change;
  if (change.kind === "ci.job_failed" && change.job && wants(entry, change.kind)) {
    const a = await ctx.gh.jobAnnotations(entry.repo, change.job.id);
    if (a.kind === "ok") full = { ...change, job: { ...change.job, annotations: a.value } };
  }
  await ctx.send(await ctx.message(full), full, wants(entry, change.kind));
}

async function tick(ctx: PollerContext, jobsSeen: Seen, entry: Entry, snap: Snapshot): Promise<void> {
  if (!JOB_KINDS.some((k) => wants(entry, k)) || ctx.atJobFloor()) return;
  let seen = jobsSeen.get(entry.key) ?? null;
  for (const run of snap.runs) {
    if (run.status === "completed" || ctx.signal.aborted) continue;
    const r = await ctx.gh.runJobs(entry.repo, run.id);
    if (r.kind === "auth") return ctx.problem(r.auth);
    if (r.kind !== "ok") continue;
    const { changes, keep } = jobChanges(seen, run, r.value, snap, ctx.now());
    seen = keep;
    jobsSeen.set(entry.key, keep);
    for (const change of changes) await sendJob(ctx, entry, change);
  }
  // No run left to read: the baseline is "nothing", so a later run's first failure is news. A read that failed
  // leaves the baseline for the next look.
  if (!jobsSeen.has(entry.key) && snap.runs.every((r) => r.status === "completed"))
    jobsSeen.set(entry.key, { failed: new Set(), stuck: new Set() });
}

/** The watcher of failed and stuck jobs: `tick` reads those of one open pull request, as just read. */
export function create(ctx: PollerContext): Watcher<[entry: Entry, snap: Snapshot]> {
  const jobsSeen: Seen = new Map();
  return {
    tick: (entry, snap) => tick(ctx, jobsSeen, entry, snap),
    forget: (watched) => {
      for (const key of jobsSeen.keys()) if (!watched.has(key)) jobsSeen.delete(key);
    },
    size: () => ({ jobsSeen: jobsSeen.size }),
  };
}
