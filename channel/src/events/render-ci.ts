/** The text of the `ci.*` events: a workflow run's start and end, an approval wait, all CI done, and one job. */
import { isId, isRepoName } from "../../../lib/github-names.mjs";
import { annotationList, clean, fenced, nameField, quotedList } from "../sanitize.ts";
import { branchField, jobField, jobLink, notYours, prLink, readLog, runLink, where, workflowField } from "./parts.ts";
import type { ChangeDetails, EventText, Snapshot } from "./types.ts";

/** ` --repo owner/name`, or "" when the repository's name is not one a command may carry. */
function repoFlag(s: Snapshot): string {
  return isRepoName(s.repo) ? ` --repo ${s.repo}` : "";
}

/** ci.workflow_started: one workflow, or how many started in the same read. */
export function workflowStarted(c: ChangeDetails): EventText {
  const at = where(c.snapshot);
  const many = (c.workflows ?? 1) > 1;
  return {
    what: many ? `CI started on ${at}: ${c.workflows} workflows.` : `CI started on ${at}.`,
    nextStep: "No action is needed yet: ci.run_all_done says when all CI on this commit has finished.",
    link: runLink(c),
    names: many
      ? fenced(nameField("one of them", clean(c.run?.name)), branchField(c))
      : fenced(workflowField(c), branchField(c)),
  };
}

/** ci.workflow_failed: the gh command that reads the failed log, and whether the log is the user's to act on. */
export function workflowFailed(c: ChangeDetails, viewer: string | null): EventText {
  const s = c.snapshot;
  const repo = repoFlag(s);
  const how = c.run && repo && isId(c.run.id) ? ` (gh run view ${c.run.id}${repo} --log-failed)` : "";
  return {
    what: `CI failed on ${where(s)}.`,
    nextStep: readLog("the failed job's log", how, notYours(s, viewer, c.run)),
    link: runLink(c),
    names: fenced(workflowField(c), branchField(c), ["failed jobs", quotedList(c.failedJobs)]),
  };
}

/** ci.workflow_succeeded. */
export function workflowSucceeded(c: ChangeDetails): EventText {
  return {
    what: `CI passed on ${where(c.snapshot)}.`,
    nextStep: "No action is needed for one workflow: ci.run_all_done says when all of them have finished.",
    link: runLink(c),
    names: fenced(workflowField(c), branchField(c)),
  };
}

/** ci.workflow_cancelled. */
export function workflowCancelled(c: ChangeDetails): EventText {
  return {
    what: `CI cancelled on ${where(c.snapshot)}.`,
    nextStep: "A cancelled run is not a failure: do not change code for it. Tell the user if they were waiting on it.",
    link: runLink(c),
    names: fenced(workflowField(c), branchField(c)),
  };
}

/**
 * What an approval wait is for. Without the cause recorded, the run says it: a completed action_required run waits
 * for a maintainer, and a run whose status is waiting is held for an environment's reviewers.
 */
function approvalCause(c: ChangeDetails): "deployment" | "maintainer" {
  if (c.approval) return c.approval;
  return c.run?.status === "completed" && c.run.conclusion === "action_required" ? "maintainer" : "deployment";
}

/**
 * ci.approval_waiting, by cause: a fork's run waiting for a maintainer is no deployment, and calling it one sends the
 * user to the wrong place.
 */
export function approvalWaiting(c: ChangeDetails): EventText {
  const at = where(c.snapshot);
  const maintainer = approvalCause(c) === "maintainer";
  return {
    what: maintainer
      ? `CI is waiting for approval on ${at}: a workflow run is waiting for a maintainer to approve the run.`
      : `CI is waiting for approval on ${at}: a workflow is held for a deployment review.`,
    nextStep: maintainer
      ? "A maintainer of the repository must approve it on GitHub (a fork's or a first-time contributor's run); do not try to approve it yourself. Tell the user."
      : "An environment's required reviewer must approve it on GitHub; do not try to approve it yourself. Tell the user.",
    link: runLink(c),
    names: fenced(workflowField(c), branchField(c)),
  };
}

/** Whether a pull request may be ready to merge, and the sentence that says why. */
interface Readiness {
  readonly ready: boolean;
  readonly text: string;
}

const MERGEABLE: Readiness = { ready: true, text: "GitHub reports it mergeable, so it may be ready to merge." };
const NOT_KNOWN: Readiness = {
  ready: false,
  text: "Whether it may merge is not known yet: GitHub is still working it out, and ci_status reads it again.",
};

/** GitHub's merge state (or `draft`) -> readiness. A Map, since the state is GitHub's text and not a key of ours. */
const READINESS: ReadonlyMap<string, Readiness> = new Map([
  ["clean", MERGEABLE],
  ["has_hooks", MERGEABLE],
  ["draft", { ready: false, text: "It is a draft, so it is not ready to merge." }],
  [
    "blocked",
    {
      ready: false,
      text: "GitHub reports it blocked: a required review, check or other rule is not met yet, so it is not ready to merge.",
    },
  ],
  [
    "behind",
    {
      ready: false,
      text: "GitHub reports its branch behind the base branch, which must be brought in first, so it is not ready to merge.",
    },
  ],
  ["dirty", { ready: false, text: "It has a merge conflict with its base branch, so it is not ready to merge." }],
  [
    "unstable",
    {
      ready: false,
      text: "GitHub reports it unstable: a check other than these workflows failed or has not finished, so it is not ready to merge yet.",
    },
  ],
]);

/**
 * Whether a PR whose CI all succeeded may be ready to merge, from GitHub's own `mergeable_state` and the draft flag:
 * `ready` only for clean (or has_hooks, clean with a hook). It is what GitHub said when the PR was read, never a
 * promise, and merging stays the user's call.
 */
function readiness(s: Snapshot): Readiness {
  const state = s.draft ? "draft" : (s.mergeStatus ?? (s.mergeableState === "dirty" ? "dirty" : "unknown"));
  return READINESS.get(state) ?? NOT_KNOWN;
}

/** ci.run_all_done's summary and action: every workflow succeeded, or which did not; and whether it may merge. */
function allDoneText(c: ChangeDetails): { what: string; nextStep: string } {
  const n = c.workflows ?? c.snapshot.runs.length;
  const failed = c.failedWorkflows?.length ?? 0;
  const cancelled = c.cancelledWorkflows?.length ?? 0;
  if (failed + cancelled > 0) {
    const which = [failed && "failed", cancelled && "cancelled"].filter(Boolean).join(" and ");
    return {
      what: `${failed + cancelled} of ${n} workflow${n === 1 ? "" : "s"} did not succeed: the ${which} ones are named at the end.`,
      nextStep: "Point the user to them; each failure's own event says what to do about it. It is not ready to merge.",
    };
  }
  if (c.conclusion === "action_required") {
    return {
      what: "A workflow is waiting for a person's approval on GitHub.",
      nextStep: "Tell the user; do not try to approve it yourself.",
    };
  }
  const r = readiness(c.snapshot);
  return {
    what: `All ${n} workflow${n === 1 ? "" : "s"} succeeded. ${r.text}`,
    nextStep: r.ready
      ? "If the user's process uses auto-merge, it is already armed and nothing is needed; otherwise tell the user it may be ready to merge. " +
        "Merge only if the user or their process says so."
      : "Tell the user it is not ready to merge yet, and why.",
  };
}

/** ci.run_all_done: the worst conclusion, then allDoneText. */
export function runAllDone(c: ChangeDetails): EventText {
  const all = allDoneText(c);
  return {
    what: `All CI workflows finished on ${where(c.snapshot)}: ${clean(c.conclusion, 30) || "finished"}. ${all.what}`,
    nextStep: all.nextStep,
    link: prLink(c),
    names: fenced(
      branchField(c),
      ["failed workflows", quotedList(c.failedWorkflows)],
      ["cancelled workflows", quotedList(c.cancelledWorkflows)],
    ),
  };
}

/** ci.job_failed: the early warning, with where the job's annotations point. */
export function jobFailed(c: ChangeDetails, viewer: string | null): EventText {
  const s = c.snapshot;
  const repo = repoFlag(s);
  const notes = annotationList(c.job?.annotations, true);
  const how = c.job && repo && isId(c.job.id) ? ` (gh run view --job ${c.job.id}${repo} --log-failed)` : "";
  return {
    what: `CI job failed on ${where(s)}, while the run is still running${notes ? "; its annotations point at the files named at the end" : ""}.`,
    nextStep: readLog("the job's log", how, notYours(s, viewer, c.run)),
    link: jobLink(c) || runLink(c),
    names: fenced(jobField(c), workflowField(c), branchField(c), ["annotations", notes]),
  };
}

/** ci.job_stuck_queued. A job's runner labels come from the workflow file, which the pull request can change. */
export function jobStuckQueued(c: ChangeDetails): EventText {
  const labels = quotedList(c.job?.labels, 40, 10);
  const min = Math.floor((c.job?.queuedSeconds ?? 0) / 60);
  return {
    what:
      `CI job queued for ${min} min with no runner on ${where(c.snapshot)}${labels ? ", asking for a runner with the labels named at the end" : ""}. ` +
      "No runner with those labels may be online, or every one is busy.",
    nextStep: "Tell the user if they are waiting on this CI: a code change cannot bring a runner online.",
    link: jobLink(c) || runLink(c),
    names: fenced(jobField(c), workflowField(c), branchField(c), ["runner labels", labels]),
  };
}

/** ci.flaky: a workflow failed and then passed on a re-run of the same commit. */
export function flaky(c: ChangeDetails): EventText {
  return {
    what: `CI flaky on ${where(c.snapshot)}: a workflow failed and then passed on a re-run of the same commit (attempt ${c.run?.runAttempt ?? "?"}).`,
    nextStep:
      "Tell the user it looks flaky and which workflow it was; do not change code for it, and re-run it only if the user asks.",
    link: runLink(c),
    names: fenced(workflowField(c), branchField(c)),
  };
}
