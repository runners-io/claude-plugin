/**
 * What the GitHub client answers with. Types only, and they import nothing, so every module that reads an answer can
 * name its shape without importing the client.
 */

/** The GitHub login as read: a token and where it came from, or why there is none. */
export type GhAuth =
  | { readonly kind: "ok"; readonly token: string; readonly source: "env" | "gh" }
  | { readonly kind: "not_installed" }
  | { readonly kind: "signed_out" };

/** A login that cannot be used: gh is not installed, or not signed in. */
export type GhProblem = Exclude<GhAuth, { kind: "ok" }>;

/** One pull request as the channel keeps it. None of its free text is kept. */
export interface PullInfo {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly merged: boolean;
  readonly headSha: string;
  readonly headRef: string;
  /**
   * The repository the head branch lives in (a fork's, for a pull request from a fork); null when GitHub no longer
   * names one, as for a deleted fork. A run counts as this pull request's only if it ran on this repository and branch.
   */
  readonly headRepo: string | null;
  /**
   * `dirty` is a merge conflict, `unknown` is "still computing", `clean` is neither. Read from GitHub's
   * `mergeable` boolean first: a draft PR's `mergeable_state` is `draft` whether or not it conflicts.
   */
  readonly mergeableState: string;
  /** GitHub's `mergeable_state` as it answered (clean, blocked, behind, dirty, unstable, draft, has_hooks, unknown). */
  readonly mergeStatus?: string;
  readonly htmlUrl: string;
  /** When it was merged or closed, GitHub's time; for the event log's latency. */
  readonly closedAt?: string;
  /** When it was opened, GitHub's time: a PR the hook handed over is watched only if this is recent. */
  readonly createdAt?: string;
  /** Who opened it (GitHub's login): a PR the hook handed over is watched only if the signed-in login opened it. */
  readonly author?: string;
  readonly updatedAt?: string;
  readonly baseRef?: string;
  readonly draft?: boolean;
  readonly labels?: readonly string[];
  /** 16 hex characters of the body's SHA-256: the body itself is untrusted text and is never kept. */
  readonly bodyHash?: string;
}

/** A push run on a base branch, in GitHub's own field names (rules.mjs reads them, in the summary script too). */
export interface BaseRunInfo {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at?: string;
  readonly updated_at?: string;
}

/** One workflow run on a pull request's head commit. */
export interface RunInfo {
  readonly id: number;
  readonly name: string;
  /** queued, in_progress, waiting, requested, pending or completed. */
  readonly status: string;
  readonly conclusion: string | null;
  readonly htmlUrl: string;
  readonly runAttempt: number;
  /** GitHub's times, for the event log's latency: when this attempt started, and when the run last changed. */
  readonly startedAt?: string;
  readonly updatedAt?: string;
  /** When GitHub created the run (a re-run keeps it): near the push that made it, for the all-done hold. */
  readonly createdAt?: string;
  /**
   * What started the run (GitHub's `event`: push, pull_request, pull_request_review, issue_comment, ...) and who
   * (`triggering_actor.login`). A review or a comment can start a workflow on the pull request's head, so its log can
   * hold that person's text: events/parts.ts `notYours` trusts only a push or pull_request run the signed-in login started.
   */
  readonly event?: string;
  readonly triggeringActor?: string;
}

/** A repository as the setup checks and the fork lookup read it. */
export interface RepoInfo {
  readonly fork: boolean;
  readonly private: boolean;
  /** `owner/name` of the repository this one was forked from, or null. */
  readonly parent: string | null;
}

/**
 * The one result shape. Every function that asks GitHub answers an ApiResult: `ok` with a value, `auth` with the
 * login problem, `not_found`, or `retry` with a reason and an optional wait (`afterMs`, in milliseconds). None throws
 * for an answer GitHub gave, or for a request that failed: a caller reads `kind` and needs no try.
 */
export type ApiResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "auth"; readonly auth: GhProblem }
  /** 404, or a 403 that is not a rate limit: the repository or PR does not exist, or this login cannot see it. */
  | { readonly kind: "not_found" }
  | { readonly kind: "retry"; readonly reason: string; readonly afterMs?: number };

/** The `retry` answer on its own: what a request that was not answered, or was refused before it was sent, gives. */
export type Retry = Extract<ApiResult<never>, { kind: "retry" }>;
