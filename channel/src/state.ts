/**
 * A subscribed pull request as the channel last saw it, and what changed between two looks. Pure: no I/O.
 *
 * The first look is a baseline. `diff(null, s)` is empty: the subscribe tool's answer gives the current state, and
 * the channel then pushes only what changes.
 *
 * Runs are compared for the same head sha only. A push resets them, so "all done" is never declared over a mix of
 * two commits.
 */
import { isFailedConclusion } from "../../lib/conclusions.mjs";
import { type EventKind, kindsWhere } from "./events/registry.ts";
import type { ChangeDetails, Snapshot } from "./events/types.ts";
import type { RunInfo } from "./github/types.ts";

/** Every kind of event the channel can push, in the registry's order. */
export const EVENT_KINDS: readonly EventKind[] = kindsWhere(() => true);

/** Whether a value from outside (a tool's argument, a setting) names an event kind. */
export function isEventKind(value: unknown): value is EventKind {
  return typeof value === "string" && (EVENT_KINDS as readonly string[]).includes(value);
}

/** One thing that changed between two looks, as the poller and format.ts pass it on. */
export interface Change extends ChangeDetails {
  readonly kind: EventKind;
}

/** A fork's run held until a maintainer approves it. With no log to read, it is an approval wait, not a failure. */
const NEEDS_APPROVAL = "action_required";
const PASSED = new Set(["success", "neutral"]);
/** Conclusions that are neither a pass nor a failure and are not reported at all. */
const IGNORED = new Set(["skipped", "stale"]);

/** What a completed run's conclusion means to the channel. */
export type Outcome = "failed" | "succeeded" | "cancelled" | "needs_approval" | "ignored";

/** Folds a completed run's conclusion to an Outcome. An unknown conclusion is a failure, never a pass. */
export function outcome(conclusion: string | null): Outcome {
  if (isFailedConclusion(conclusion)) return "failed";
  if (conclusion && PASSED.has(conclusion)) return "succeeded";
  if (conclusion === "cancelled") return "cancelled";
  if (conclusion === NEEDS_APPROVAL) return "needs_approval";
  if (conclusion && IGNORED.has(conclusion)) return "ignored";
  return "failed"; // an unknown conclusion on a completed run is not a pass
}

const done = (r: RunInfo) => r.status === "completed";
const allDone = (runs: readonly RunInfo[]) => runs.length > 0 && runs.every(done);

/** A run started over: a new attempt, or a completed run running again. */
function restarted(prev: RunInfo, next: RunInfo): boolean {
  return next.runAttempt !== prev.runAttempt || (done(prev) && !done(next));
}

/** The kind a finished run is reported as, by its outcome. An ignored run is not reported. */
const FINISHED_KIND = {
  failed: "ci.workflow_failed",
  succeeded: "ci.workflow_succeeded",
  needs_approval: "ci.approval_waiting",
  cancelled: "ci.workflow_cancelled",
} as const satisfies Record<Exclude<Outcome, "ignored">, EventKind>;

/** What a run that just finished is reported as: its end, and ci.flaky when it passed on a re-run of a failure. */
function finishedChanges(prev: Snapshot, next: Snapshot, run: RunInfo): Change[] {
  const o = outcome(run.conclusion);
  if (o === "ignored") return [];
  const kind = FINISHED_KIND[o];
  const end: Change =
    kind === "ci.approval_waiting"
      ? { kind, snapshot: next, run, approval: "maintainer" }
      : { kind, snapshot: next, run };
  const failedAttempt = prev.headSha === next.headSha ? prev.failedAttempts?.[run.id] : undefined;
  const flaky = o === "succeeded" && failedAttempt !== undefined && run.runAttempt > failedAttempt;
  return flaky ? [end, { kind: "ci.flaky", snapshot: next, run }] : [end];
}

/**
 * What one run's change since `old` (the same run at the last look, on the same head) is reported as. Null when the
 * run did not change; empty when it changed to something that is not reported.
 */
function runChanges(prev: Snapshot, next: Snapshot, run: RunInfo, old: RunInfo | undefined): Change[] | null {
  const fresh = !old || restarted(old, run);
  if (done(run)) return fresh || !done(old) ? finishedChanges(prev, next, run) : null;
  if (run.status === "waiting") {
    const began = fresh || old.status !== "waiting";
    return began ? [{ kind: "ci.approval_waiting", snapshot: next, run, approval: "deployment" }] : null;
  }
  return fresh ? [{ kind: "ci.workflow_started", snapshot: next, run }] : null;
}

/** A conflict that appeared or went. GitHub's `unknown` (still computing) is never a change. */
function conflictChanges(prev: Snapshot, next: Snapshot): Change[] {
  if (next.mergeableState === "unknown" || next.mergeableState === prev.mergeableState) return [];
  if (next.mergeableState === "dirty") return [{ kind: "pr.conflict", snapshot: next }];
  return prev.mergeableState === "dirty" ? [{ kind: "pr.conflict_resolved", snapshot: next }] : [];
}

/** The draft flag turned. Not read on either side is never a change. */
function draftChanges(prev: Snapshot, next: Snapshot): Change[] {
  if (prev.draft === undefined || next.draft === undefined || prev.draft === next.draft) return [];
  return [{ kind: next.draft ? "pr.converted_to_draft" : "pr.ready_for_review", snapshot: next }];
}

/** The labels added and removed, each sorted. */
function labelChanges(prev: Snapshot, next: Snapshot): Change[] {
  if (!prev.labels || !next.labels) return [];
  const was = new Set(prev.labels);
  const now = new Set(next.labels);
  const labelsAdded = [...now].filter((l) => !was.has(l)).sort();
  const labelsRemoved = [...was].filter((l) => !now.has(l)).sort();
  if (!labelsAdded.length && !labelsRemoved.length) return [];
  return [{ kind: "pr.labels_changed", snapshot: next, labelsAdded, labelsRemoved }];
}

/** The description's hash changed. */
function bodyChanges(prev: Snapshot, next: Snapshot): Change[] {
  if (prev.bodyHash == null || next.bodyHash == null || prev.bodyHash === next.bodyHash) return [];
  return [{ kind: "pr.body_edited", snapshot: next }];
}

/** What changed from `prev` to `next`. Empty for the first look (`prev` null), which is a baseline. */
export function diff(prev: Snapshot | null, next: Snapshot): Change[] {
  if (!prev) return [];
  if (next.state === "merged" && prev.state !== "merged") return [{ kind: "pr.merged", snapshot: next }];
  if (next.state === "closed" && prev.state !== "closed") return [{ kind: "pr.closed", snapshot: next }];
  if (next.state !== "open") return [];

  const before = new Map(prev.headSha === next.headSha ? prev.runs.map((r) => [r.id, r] as const) : []);
  const perRun = next.runs.map((run) => runChanges(prev, next, run, before.get(run.id)));
  const changes: Change[] = perRun.flatMap((c) => c ?? []);
  // All done is said only when a run changed, an unreported change included.
  const all = perRun.some((c) => c !== null) ? allDoneChange(next) : null;
  if (all) changes.push(all);
  return [
    ...changes,
    ...conflictChanges(prev, next),
    ...draftChanges(prev, next),
    ...labelChanges(prev, next),
    ...bodyChanges(prev, next),
  ];
}

/**
 * The snapshot to keep for next time. GitHub answers `unknown` while it recomputes mergeability after a push, so the
 * last known value is kept through it. A still-conflicted PR is then not reported twice.
 */
export function carry(prev: Snapshot | null, next: Snapshot): Snapshot {
  const failedAttempts: Record<number, number> = {
    ...(prev && prev.headSha === next.headSha ? prev.failedAttempts : {}),
  };
  for (const r of next.runs) if (done(r) && outcome(r.conclusion) === "failed") failedAttempts[r.id] = r.runAttempt;
  const kept = { ...next, failedAttempts };
  if (prev && next.mergeableState === "unknown") return { ...kept, mergeableState: prev.mergeableState };
  return kept;
}

/**
 * The ci.run_all_done for a snapshot whose runs have all finished, or null while any has not. `workflows` counts the
 * runs reported on. The poller holds the event until the head has had its window to register workflows (poller.ts).
 */
export function allDoneChange(next: Snapshot): Change | null {
  if (!allDone(next.runs)) return null;
  const reported = next.runs.filter((r) => outcome(r.conclusion) !== "ignored");
  const has = (o: Outcome) => reported.some((r) => outcome(r.conclusion) === o);
  const worst = has("failed")
    ? "failure"
    : has("needs_approval")
      ? NEEDS_APPROVAL
      : has("cancelled")
        ? "cancelled"
        : "success";
  const failedWorkflows = reported.filter((r) => outcome(r.conclusion) === "failed").map((r) => r.name);
  const cancelledWorkflows = reported.filter((r) => outcome(r.conclusion) === "cancelled").map((r) => r.name);
  return {
    kind: "ci.run_all_done",
    snapshot: next,
    conclusion: worst,
    failedWorkflows,
    cancelledWorkflows,
    workflows: reported.length,
  };
}

/** Whether a PR has a conflict, a failed run or a run waiting for approval: worth saying on the first look. */
export function needsAttention(s: Snapshot): boolean {
  return (
    s.mergeableState === "dirty" ||
    s.runs.some(
      (r) => r.status === "waiting" || (done(r) && ["failed", "needs_approval"].includes(outcome(r.conclusion))),
    )
  );
}
