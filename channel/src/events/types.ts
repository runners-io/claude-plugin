/**
 * The shapes the event registry and state.ts share: a pull request as one look saw it, and what a change carries.
 * Types only, so both can import them without a cycle. state.ts re-exports them and adds the kind (Change).
 */
import type { RunInfo } from "../github/types.ts";

/** One pull request and its head's runs, as GitHub answered at one look. */
export interface Snapshot {
  readonly repo: string;
  readonly pr: number;
  readonly state: "open" | "merged" | "closed";
  readonly headSha: string;
  readonly headRef: string;
  /** GitHub's `mergeable_state`: `dirty` is a conflict, `unknown` is "still computing". */
  readonly mergeableState: string;
  /** GitHub's `mergeable_state` unfolded (clean, blocked, behind, ...), for whether the PR may be ready to merge. */
  readonly mergeStatus?: string;
  readonly prUrl: string;
  readonly runs: readonly RunInfo[];
  /** When the PR was merged or closed, GitHub's time. */
  readonly closedAt?: string;
  /** When the PR was opened (GitHub's time); read only to screen a PR the hook handed over. */
  readonly createdAt?: string;
  /** Who opened it: screens a PR the hook handed over, and decides a failure's wording (events/parts.ts `notYours`). */
  readonly author?: string;
  /** The head branch's repository: another repository than `repo` is a fork, whose CI logs a stranger can write. */
  readonly headRepo?: string;
  /** When GitHub last changed the PR, for the latency of a label, draft or body change. */
  readonly updatedAt?: string;
  readonly baseRef?: string;
  readonly draft?: boolean;
  /** Label names. Absent when not read, which is never a change. */
  readonly labels?: readonly string[];
  /** A hash of the PR's body, never the body: the body is untrusted text and only its change is reported. */
  readonly bodyHash?: string | null;
  /** Run id -> the attempt that failed, for this head sha only (carried by `carry`), to tell a flaky re-run. */
  readonly failedAttempts?: Readonly<Record<number, number>>;
}

/** Everything a change carries but its kind: what an event's text, attributes and time are made from. */
export interface ChangeDetails {
  readonly snapshot: Snapshot;
  /** The run the change is about, for the `ci.workflow_*` and approval kinds. */
  readonly run?: RunInfo;
  /**
   * For `ci.approval_waiting`: what it waits for. `deployment`: an environment's required reviewers (the run's status
   * is waiting). `maintainer`: approval of a fork's or first-time contributor's run (completed as action_required).
   */
  readonly approval?: "deployment" | "maintainer";
  /** Filled in by the poller for a failed run, from the run's jobs. */
  readonly failedJobs?: readonly string[];
  /** For `ci.run_all_done`: failure, cancelled or success, the worst of the runs. */
  readonly conclusion?: string;
  /** For `ci.run_all_done`: the names of the workflows that failed, in the order GitHub lists them. */
  readonly failedWorkflows?: readonly string[];
  /** For `ci.run_all_done`: the names of the workflows that were cancelled. */
  readonly cancelledWorkflows?: readonly string[];
  readonly labelsAdded?: readonly string[];
  readonly labelsRemoved?: readonly string[];
  /** For `base.red` and `base.green`: every watched PR on that base, the event being about the base, not one PR. */
  readonly prs?: readonly number[];
  /** For `base.red`: the base branch's failing workflows. */
  readonly failing?: readonly string[];
  /** For ci.job_failed and ci.job_stuck_queued (jobs.ts): the job; never an annotation's message. */
  readonly job?: {
    readonly id: number;
    readonly name: string;
    readonly labels: readonly string[];
    readonly url?: string;
    readonly queuedSeconds?: number;
    readonly annotations?: readonly { readonly path: string; readonly line: number | null; readonly level: string }[];
  };
  /** For the review kinds (reviews.ts): who, file:line, links and counts; never a review's or a comment's text. */
  readonly review?: {
    readonly login?: string;
    readonly authorType?: "bot" | "member" | "outside";
    readonly path?: string;
    readonly line?: number | null;
    readonly url?: string;
    readonly unresolved?: number;
    readonly mergeState?: string;
    readonly decision?: string;
  };
  /** For `ci.workflow_started`: how many workflows started on this head commit in the same read. */
  readonly workflows?: number;
  /** GitHub's (or a local log's) time for the change, when the snapshot's own times do not give it. */
  readonly at?: string;
}

/** An event's own words and names, before the reply sentence joins them (format.ts `toMessage`). */
export interface EventText {
  /** What happened. */
  readonly what: string;
  /** What to do now. */
  readonly nextStep: string;
  /** A safe link, or none. */
  readonly link?: string;
  /** The fenced names (sanitize.ts `fenced`), or none. */
  readonly names?: string;
}
