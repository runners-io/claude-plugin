/**
 * Every kind of event the channel can push, one row each: its family, whether the automatic watch leaves it out,
 * whether the per-PR throttle lets it past, where GitHub's time for it is read, and the function that writes its text.
 *
 * The lists the rest of the channel uses are read off this table: EVENT_KINDS (state.ts), AUTO_QUIET_KINDS
 * (subscriptions.ts), THROTTLE_EXEMPT_KINDS and githubTime (poller/outbox.ts) and toMessage (format.ts). The rows'
 * order is the order kinds are listed in, to Claude and to an MCP client. A new kind is one row here and one render
 * function.
 */
import { lastRunUpdated, noTime, prClosed, prUpdated, runStarted, runUpdated, type TimeOf } from "./github-time.ts";
import * as base from "./render-base.ts";
import * as ci from "./render-ci.ts";
import * as pr from "./render-pr.ts";
import * as review from "./render-review.ts";
import type { ChangeDetails, EventText } from "./types.ts";

/** The families of event kinds. One render module each (`render-<group>.ts`). */
export const EVENT_GROUPS = ["ci", "pr", "review", "base"] as const;

/** One of EVENT_GROUPS. */
export type EventGroup = (typeof EVENT_GROUPS)[number];

/** One event kind's row. */
export interface EventEntry {
  readonly kind: string;
  readonly group: EventGroup;
  /** False, or the kind's place among AUTO_QUIET_KINDS, which the instructions name in that order. */
  readonly autoQuiet: false | number;
  /** Whether the per-PR throttle never holds the kind back (poller/outbox.ts). */
  readonly throttleExempt: boolean;
  /** GitHub's own time for a change of this kind, when the change carries none itself. */
  readonly githubTime: TimeOf;
  /** The event's own words and names. `viewer` is the signed-in login, or null when it is not known. */
  readonly render: (c: ChangeDetails, viewer: string | null) => EventText;
}

/** What a row may say beyond its kind, group and text; left out, a kind is neither quiet nor exempt. */
type Options = Partial<Pick<EventEntry, "autoQuiet" | "throttleExempt" | "githubTime">>;

/** One row. The kind keeps its literal type, which is what makes EventKind a union. */
function event<K extends string>(
  kind: K,
  group: EventGroup,
  render: EventEntry["render"],
  options: Options = {},
): EventEntry & { readonly kind: K } {
  return { kind, group, render, autoQuiet: false, throttleExempt: false, githubTime: runUpdated, ...options };
}

/** The table. */
export const EVENTS = [
  event("ci.workflow_started", "ci", ci.workflowStarted, { autoQuiet: 2, githubTime: runStarted }),
  event("ci.workflow_succeeded", "ci", ci.workflowSucceeded, { autoQuiet: 1 }),
  event("ci.workflow_failed", "ci", ci.workflowFailed),
  event("ci.workflow_cancelled", "ci", ci.workflowCancelled),
  event("ci.approval_waiting", "ci", ci.approvalWaiting),
  event("ci.run_all_done", "ci", ci.runAllDone, { throttleExempt: true, githubTime: lastRunUpdated }),
  event("ci.job_failed", "ci", ci.jobFailed),
  event("ci.job_stuck_queued", "ci", ci.jobStuckQueued, { autoQuiet: 3 }),
  event("pr.conflict", "pr", pr.conflict, { githubTime: noTime }),
  event("pr.conflict_resolved", "pr", pr.conflictResolved, { githubTime: noTime }),
  event("pr.merged", "pr", pr.merged, { throttleExempt: true, githubTime: prClosed }),
  event("pr.closed", "pr", pr.closed, { throttleExempt: true, githubTime: prClosed }),
  event("pr.head_moved", "pr", pr.headMoved, { githubTime: prUpdated }),
  event("pr.labels_changed", "pr", pr.labelsChanged, { githubTime: prUpdated }),
  event("pr.ready_for_review", "pr", pr.readyForReview, { githubTime: prUpdated }),
  event("pr.converted_to_draft", "pr", pr.convertedToDraft, { githubTime: prUpdated }),
  event("pr.body_edited", "pr", pr.bodyEdited, { githubTime: prUpdated }),
  event("ci.flaky", "ci", ci.flaky),
  event("base.red", "base", base.red),
  event("base.green", "base", base.green),
  event("pr.approved", "review", review.approved),
  event("pr.changes_requested", "review", review.changesRequested),
  event("pr.review_thread_added", "review", review.reviewThreadAdded),
  event("pr.review_thread_resolved", "review", review.reviewThreadResolved),
  event("pr.ready_to_merge", "review", review.readyToMerge),
] as const;

/** One of the table's kinds. */
export type EventKind = (typeof EVENTS)[number]["kind"];

const BY_KIND: ReadonlyMap<string, EventEntry> = new Map(EVENTS.map((e) => [e.kind, e]));

/** The row of one kind. */
export function eventOf(kind: EventKind): EventEntry {
  const entry = BY_KIND.get(kind);
  if (!entry) throw new Error(`no event kind ${JSON.stringify(kind)}`);
  return entry;
}

/** The kinds whose rows `pick` accepts, in the table's order. */
export function kindsWhere(pick: (entry: EventEntry) => boolean): EventKind[] {
  return EVENTS.filter(pick).map((e) => e.kind);
}
