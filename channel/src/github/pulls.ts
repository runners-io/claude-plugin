/**
 * The readings: what the channel asks GitHub for, each one path (or one GraphQL query) and the mapping from GitHub's
 * JSON to the shapes in types.ts. None of GitHub's JSON is trusted to be there, so every field is checked as it is
 * read, and a stored answer is checked again before it is used.
 *
 * One path has one mapping: the transport's cache is keyed on the path, so a second mapping on the same path would
 * be handed the first one's shape.
 */
import { createHash } from "node:crypto";

import { FAILED_CONCLUSIONS } from "../../../lib/conclusions.mjs";
import { isId, isRepoName } from "../../../lib/github-names.mjs";
import { type Annotation, type JobInfo, parseAnnotations, parseJobs } from "../jobs.ts";
import { parseReviewRequests, REQUESTS_QUERY, REQUESTS_SEARCH, type RequestsReading } from "../requests.ts";
import { parseReviewState, REVIEW_QUERY, type ReviewState } from "../reviews.ts";
import { isOpenPulls, type OpenPull, openPullsPath, parseOpenPulls } from "../scopes.ts";
import type { ApiResult, BaseRunInfo, PullInfo, RepoInfo, RunInfo } from "./types.ts";

/** What a reading asks through: the transport's GET and GraphQL query, each answering an ApiResult. */
export interface Reads {
  get<T>(
    path: string,
    freshMs: number,
    map: (json: unknown) => T,
    valid?: (value: unknown) => boolean,
  ): Promise<ApiResult<T>>;
  graphql<T>(
    key: string,
    freshMs: number,
    query: string,
    variables: Record<string, unknown>,
    parse: (body: unknown) => T | null,
  ): Promise<ApiResult<T>>;
}

/** The parts of GitHub's JSON the channel reads; everything is optional because none of it is trusted to be there. */
interface GhPullJson {
  number?: number;
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  closed_at?: string | null;
  head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null };
  mergeable?: boolean | null;
  mergeable_state?: string;
  html_url?: string;
  user?: { login?: string };
  created_at?: string;
  updated_at?: string;
  draft?: boolean;
  labels?: unknown;
  base?: { ref?: string };
  body?: string | null;
}

interface GhRunJson {
  id?: number;
  name?: string | null;
  display_title?: string;
  status?: string | null;
  conclusion?: string | null;
  html_url?: string;
  run_attempt?: number;
  head_branch?: string | null;
  head_repository?: { full_name?: string } | null;
  created_at?: string;
  run_started_at?: string;
  updated_at?: string;
  event?: unknown;
  triggering_actor?: { login?: unknown } | null;
}

/** A run as GitHub lists it for a commit, with the branch and repository it ran on. */
type HeadRun = RunInfo & { readonly headBranch: string | null; readonly headRepo: string | null };

/** A job that did not do its work: one that failed, and one that was cancelled. */
const FAILED_JOB: ReadonlySet<string> = new Set([...FAILED_CONCLUSIONS, "cancelled"]);

/** Every status GitHub gives a workflow run or a job (a check run). A stored entry with any other is not trusted. */
export const RUN_STATUSES: ReadonlySet<string> = new Set([
  "requested",
  "queued",
  "pending",
  "waiting",
  "in_progress",
  "completed",
]);
/** Every conclusion GitHub gives a finished run or job; null while it runs. */
export const CONCLUSIONS: ReadonlySet<string> = new Set([
  "success",
  "failure",
  "neutral",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
]);

/** The signed-in login is asked for again only after this long: it changes with a new sign-in, not between passes. */
const LOGIN_FRESH_MS = 6 * 60 * 60_000;

type Loose = Record<string, unknown>;
const each = (v: unknown, ok: (x: Loose) => boolean): boolean =>
  Array.isArray(v) && v.every((x) => x !== null && typeof x === "object" && ok(x as Loose));
const optString = (v: unknown): boolean => v === undefined || typeof v === "string";
const nullString = (v: unknown): boolean => v === null || typeof v === "string";
/** A status and conclusion GitHub uses, and an id. */
const runShape = (r: Loose): boolean =>
  isId(r.id) &&
  typeof r.name === "string" &&
  typeof r.status === "string" &&
  RUN_STATUSES.has(r.status) &&
  (r.conclusion === null || (typeof r.conclusion === "string" && CONCLUSIONS.has(r.conclusion)));

/**
 * What a stored answer must look like to be used (shared.ts): another process of this user can write the store, and
 * a run's or job's id goes into a `gh run view` sentence, its status decides the cadence and the events.
 */
export const STORED = {
  runs: (v: unknown) =>
    each(
      v,
      (r) =>
        runShape(r) &&
        nullString(r.headBranch) &&
        nullString(r.headRepo) &&
        optString(r.event) &&
        optString(r.triggeringActor) &&
        Number.isFinite(r.runAttempt),
    ),
  baseRuns: (v: unknown) => each(v, runShape),
  jobs: (v: unknown) => each(v, (j) => runShape(j) && Array.isArray(j.labels) && typeof j.url === "string"),
  prNumber: (v: unknown) => v === null || isId(v),
  repo: (v: unknown) => {
    const r = (v ?? {}) as Loose;
    return (
      v !== null &&
      typeof v === "object" &&
      typeof r.fork === "boolean" &&
      typeof r.private === "boolean" &&
      (r.parent === null || (typeof r.parent === "string" && isRepoName(r.parent)))
    );
  },
};

/** `{ [key]: v }` when `v` is a string, and nothing otherwise: an optional field is absent, never undefined. */
const text = <K extends string>(key: K, v: unknown): { readonly [P in K]?: string } =>
  typeof v === "string" ? ({ [key]: v } as { readonly [P in K]: string }) : {};
/** The string, or null for anything else. */
const orNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The labels' names, sorted. An entry without a name is dropped. */
function labelNames(labels: unknown[]): string[] {
  return labels
    .map((l) => (l && typeof (l as { name?: unknown }).name === "string" ? String((l as { name: string }).name) : ""))
    .filter(Boolean)
    .sort();
}

/** `dirty`, `clean` or `unknown`, from `mergeable` (true, false or null) and then `mergeable_state`. */
function mergeability(p: GhPullJson): string {
  if (p.mergeable === false) return "dirty";
  if (p.mergeable === true) return "clean";
  return p.mergeable_state === "dirty" ? "dirty" : "unknown";
}

/** 16 hex characters of the body's SHA-256: the body itself is untrusted text and is never kept. */
const bodyHash = (body: unknown): string =>
  createHash("sha256")
    .update(typeof body === "string" ? body : "")
    .digest("hex")
    .slice(0, 16);

/** The fields of a pull request that are there only when GitHub gave them, in the order they are kept. */
const pullOptional = (p: GhPullJson) => ({
  ...text("closedAt", p.merged_at ?? p.closed_at),
  ...text("createdAt", p.created_at),
  ...text("author", p.user?.login),
  ...text("updatedAt", p.updated_at),
  ...text("baseRef", p.base?.ref),
  ...(typeof p.draft === "boolean" ? { draft: p.draft } : {}),
  ...(Array.isArray(p.labels) ? { labels: labelNames(p.labels) } : {}),
});

/** GitHub's pull request JSON as PullInfo. */
export function toPull(j: unknown): PullInfo {
  const p = (j ?? {}) as GhPullJson;
  return {
    number: Number(p.number),
    state: p.state === "closed" ? "closed" : "open",
    merged: p.merged === true || Boolean(p.merged_at),
    headSha: String(p.head?.sha ?? ""),
    headRef: String(p.head?.ref ?? ""),
    headRepo: orNull(p.head?.repo?.full_name),
    mergeableState: mergeability(p),
    mergeStatus: typeof p.mergeable_state === "string" ? p.mergeable_state : "unknown",
    htmlUrl: String(p.html_url ?? ""),
    ...pullOptional(p),
    bodyHash: bodyHash(p.body),
  };
}

/** The runs in GitHub's answer that carry an id. */
const workflowRuns = (j: unknown): GhRunJson[] =>
  (((j as { workflow_runs?: unknown }).workflow_runs ?? []) as GhRunJson[]).filter((r) => isId(r.id));

/** What every run reading keeps: the id, a name, the status and the conclusion. */
const runBasics = (r: GhRunJson) => ({
  id: Number(r.id),
  name: String(r.name ?? r.display_title ?? "a workflow"),
  status: String(r.status ?? "queued"),
  conclusion: orNull(r.conclusion),
});

/** One run on a commit, with where it ran. */
const toHeadRun = (r: GhRunJson): HeadRun => ({
  headBranch: orNull(r.head_branch),
  headRepo: orNull(r.head_repository?.full_name),
  ...runBasics(r),
  htmlUrl: String(r.html_url ?? ""),
  runAttempt: Number(r.run_attempt ?? 1),
  ...text("startedAt", r.run_started_at ?? r.created_at),
  ...text("updatedAt", r.updated_at),
  ...text("createdAt", r.created_at),
  ...text("event", r.event),
  ...text("triggeringActor", r.triggering_actor?.login),
});

/** One push run on a base branch, in GitHub's own field names. */
const toBaseRun = (r: GhRunJson): BaseRunInfo => ({
  ...runBasics(r),
  ...text("created_at", r.created_at),
  ...text("updated_at", r.updated_at),
});

/** GitHub's repository JSON as RepoInfo. */
function toRepo(j: unknown): RepoInfo {
  const r = (j ?? {}) as { fork?: unknown; private?: unknown; parent?: { full_name?: unknown } | null };
  const parent = r.parent?.full_name;
  return {
    fork: r.fork === true,
    private: r.private === true,
    parent: isRepoName(parent) ? parent : null,
  };
}

/**
 * The signed-in login's name ("" when GitHub gives none), read rarely: it changes only with `gh auth login`, and the
 * shared store keys its answers by login.
 */
export function viewerLogin(reads: Reads): Promise<ApiResult<string>> {
  return reads.get("/user", LOGIN_FRESH_MS, (j) => {
    const login = (j as { login?: unknown }).login;
    return typeof login === "string" ? login : "";
  });
}

/**
 * The repository itself: whether GitHub shows it to this login, whether it is a fork, and of which repository
 * (`parent`, or null). A name GitHub would not allow is not_found, without a request.
 */
export async function repoInfo(reads: Reads, repo: string, freshMs: number): Promise<ApiResult<RepoInfo>> {
  if (!isRepoName(repo)) return { kind: "not_found" };
  return reads.get(`/repos/${repo}`, freshMs, toRepo, STORED.repo);
}

/** One pull request, as PullInfo. Its body is untrusted text: only a hash of it is kept. */
export function getPull(reads: Reads, repo: string, pr: number, freshMs: number): Promise<ApiResult<PullInfo>> {
  return reads.get(`/repos/${repo}/pulls/${pr}`, freshMs, toPull);
}

/** The open pull request in `repo` whose head is `headOwner`'s branch `branch`, or null. */
export function findOpenPull(
  reads: Reads,
  repo: string,
  head: { readonly owner: string; readonly branch: string },
  freshMs: number,
): Promise<ApiResult<number | null>> {
  const q = new URLSearchParams({ head: `${head.owner}:${head.branch}`, state: "open", per_page: "5" });
  return reads.get(
    `/repos/${repo}/pulls?${q}`,
    freshMs,
    (j) => {
      const first = Array.isArray(j) ? (j[0] as { number?: unknown } | undefined) : undefined;
      return first && isId(first.number) ? first.number : null;
    },
    STORED.prNumber,
  );
}

/**
 * A repository's open pull requests, newest first, for a repository scope (scopes.ts): one conditional GET, a 304
 * while the list is unchanged. `full`: the page came back full, so the repository may hold more than these. A name
 * GitHub would not allow is not_found, without a request.
 */
export async function openPulls(
  reads: Reads,
  repo: string,
  freshMs: number,
): Promise<ApiResult<{ pulls: OpenPull[]; full: boolean }>> {
  const path = openPullsPath(repo);
  if (path === null) return { kind: "not_found" };
  const r = await reads.get(path, freshMs, parseOpenPulls, (v) => v === null || isOpenPulls(v));
  if (r.kind !== "ok") return r;
  return r.value === null
    ? { kind: "retry", reason: "GitHub answered something that is not a list of pull requests" }
    : { kind: "ok", value: r.value };
}

/**
 * The pull request's own runs on its head commit. GitHub answers `head_sha` with every run on that commit in the
 * repository, a stranger's pull request from a fork included, so only runs on the head's own repository and branch
 * are kept. A head repository GitHub no longer names (a deleted fork) matches nothing.
 */
export async function runsForSha(
  reads: Reads,
  repo: string,
  sha: string,
  head: { readonly ref: string; readonly repo: string | null },
  freshMs: number,
): Promise<ApiResult<RunInfo[]>> {
  const q = new URLSearchParams({ head_sha: sha, branch: head.ref, per_page: "100" });
  const all = await reads.get(
    `/repos/${repo}/actions/runs?${q}`,
    freshMs,
    (j) => workflowRuns(j).map(toHeadRun),
    STORED.runs,
  );
  if (all.kind !== "ok") return all;
  const own = head.repo?.toLowerCase();
  return {
    kind: "ok",
    value: all.value
      .filter((r) => own !== undefined && r.headRepo?.toLowerCase() === own && r.headBranch === head.ref)
      .map(({ headBranch: _b, headRepo: _r, ...run }) => run),
  };
}

/** The latest push runs on a branch: the base branch's health (rules.mjs `baseVerdict`). */
export function baseRuns(
  reads: Reads,
  repo: string,
  branch: string,
  freshMs: number,
): Promise<ApiResult<BaseRunInfo[]>> {
  // 100, the most one request returns: a busy base branch starts dozens of workflows a push.
  const q = new URLSearchParams({ branch, event: "push", per_page: "100" });
  return reads.get(`/repos/${repo}/actions/runs?${q}`, freshMs, (j) => workflowRuns(j).map(toBaseRun), STORED.baseRuns);
}

/** A run's jobs (jobs.ts), with an ETag through the shared store: an unchanged answer is a 304. */
export function runJobs(reads: Reads, repo: string, runId: number, freshMs: number): Promise<ApiResult<JobInfo[]>> {
  return reads.get(`/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, freshMs, parseJobs, STORED.jobs);
}

/** A job's annotations, path, line and level only (jobs.ts): a job is a check run, and has the same id. */
export function jobAnnotations(
  reads: Reads,
  repo: string,
  jobId: number,
  freshMs: number,
): Promise<ApiResult<Annotation[]>> {
  return reads.get(`/repos/${repo}/check-runs/${jobId}/annotations?per_page=50`, freshMs, parseAnnotations);
}

/** The names of a run's failed jobs, read through runJobs so the jobs path keeps its one mapping. */
export async function failedJobs(
  reads: Reads,
  repo: string,
  runId: number,
  freshMs: number,
): Promise<ApiResult<string[]>> {
  const jobs = await runJobs(reads, repo, runId, freshMs);
  if (jobs.kind !== "ok") return jobs;
  return {
    kind: "ok",
    value: jobs.value.filter((x) => x.conclusion !== null && FAILED_JOB.has(x.conclusion)).map((x) => x.name),
  };
}

/**
 * One pull request's reviews, threads and merge state (reviews.ts), in one GraphQL query: 1 point of GraphQL's
 * own budget. GraphQL has no conditional requests, so the shared store is what stops N sessions paying N times:
 * an answer younger than `freshMs` (milliseconds) from any session is used as it is.
 */
export function reviewState(reads: Reads, repo: string, pr: number, freshMs: number): Promise<ApiResult<ReviewState>> {
  const [owner, name] = repo.split("/");
  return reads.graphql(
    `graphql:review:${repo.toLowerCase()}#${pr}`,
    freshMs,
    REVIEW_QUERY,
    { owner, name, number: pr },
    parseReviewState,
  );
}

/**
 * This login's open review requests (requests.ts): one GraphQL search, shared by every session for `freshMs`.
 * Not about a watched pull request; the poller reads it only when review requests are on.
 */
export function reviewRequests(reads: Reads, freshMs: number): Promise<ApiResult<RequestsReading>> {
  return reads.graphql("graphql:review-requests", freshMs, REQUESTS_QUERY, { q: REQUESTS_SEARCH }, parseReviewRequests);
}
