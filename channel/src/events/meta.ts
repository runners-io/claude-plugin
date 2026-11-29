/**
 * The attributes of an event's `<channel>` tag: what the event is about, for routing. Every value is cleaned
 * (sanitize.ts), an empty one is left out, and a key Claude Code would drop (META_KEY) is never written.
 */
import { annotationList, clean, labelList, META_KEY, plainList, safeLink } from "../sanitize.ts";
import type { Change } from "../state.ts";

/**
 * The <channel> attributes whose values are names the repository chose. The names fence covers the body. These say
 * the same names again as attributes, so the instructions name each one as data (instructions.ts). Every other
 * attribute is ours or GitHub's: a kind, an id, a number, a link, a state.
 */
export const REPOSITORY_ATTRIBUTES = [
  "branch",
  "workflow",
  "job",
  "labels",
  "annotations",
  "labels_added",
  "labels_removed",
  "failing",
  "failed",
  "cancelled",
  "reviewer",
  "path",
  "base",
  "requester",
] as const;

/** The number as text, or "" when it is not a number. */
const count = (value: unknown): string => (typeof value === "number" ? String(value) : "");

/** The most specific link the change has: its job, its run, its review, then the pull request. */
function linkOf(c: Change): string {
  return safeLink(c.job?.url) || safeLink(c.run?.htmlUrl) || safeLink(c.review?.url) || safeLink(c.snapshot.prUrl);
}

/** Up to twenty pull request numbers, comma-separated. */
function prNumbers(prs: readonly number[] | undefined): string {
  return (prs ?? [])
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 20)
    .join(",");
}

/** What the change says about its run and its job, as [key, value] pairs. */
function runAndJob(c: Change): [string, string][] {
  return [
    ["workflow", c.run ? clean(c.run.name) : ""],
    ["run_id", c.run ? String(c.run.id) : ""],
    ["conclusion", clean(c.run?.conclusion ?? c.conclusion, 30)],
    ["url", linkOf(c)],
    ["job", c.job ? clean(c.job.name, 80) : ""],
    ["job_id", c.job ? String(c.job.id) : ""],
    ["labels", c.job ? labelList(c.job.labels) : ""],
    ["queued_seconds", count(c.job?.queuedSeconds)],
    ["annotations", annotationList(c.job?.annotations)],
  ];
}

/** What the change says about labels, workflow lists, its review and its base, as [key, value] pairs. */
function namesAndReview(c: Change): [string, string][] {
  return [
    ["labels_added", labelList(c.labelsAdded)],
    ["labels_removed", labelList(c.labelsRemoved)],
    ["failing", plainList(c.failing)],
    ["failed", plainList(c.failedWorkflows)],
    ["cancelled", plainList(c.cancelledWorkflows)],
    ["reviewer", clean(c.review?.login, 60)],
    ["author_type", clean(c.review?.authorType, 10)],
    ["path", clean(c.review?.path, 200)],
    ["line", count(c.review?.line)],
    ["unresolved", count(c.review?.unresolved)],
    ["merge_state", clean(c.review?.mergeState, 20)],
    ["review_decision", clean(c.review?.decision, 30)],
    ["prs", prNumbers(c.prs)],
    ["base", c.failing || c.kind === "base.green" ? clean(c.snapshot.baseRef, 100) : ""],
  ];
}

/** One change's attributes, in the order they are written. */
export function metaOf(c: Change): Record<string, string> {
  const s = c.snapshot;
  const meta: Record<string, string> = { kind: c.kind, repo: clean(s.repo, 140), pr: String(s.pr) };
  const pairs: [string, string][] = [
    ["branch", clean(s.headRef, 100)],
    ["sha", clean(s.headSha, 40)],
    ...runAndJob(c),
    ...namesAndReview(c),
  ];
  for (const [key, value] of pairs) if (value && META_KEY.test(key)) meta[key] = value;
  if (c.workflows) meta.workflows = String(c.workflows);
  return meta;
}
