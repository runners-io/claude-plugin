/**
 * The GitHub client as the rest of the channel uses it: the readings (pulls.ts) asked through one transport
 * (transport.ts) with the user's own login (auth.ts). runners.io is not involved: nothing is sent to it and it holds
 * no credential.
 */
import type { Annotation, JobInfo } from "../jobs.ts";
import type { RequestsReading } from "../requests.ts";
import type { ReviewState } from "../reviews.ts";
import type { OpenPull } from "../scopes.ts";
import type { SharedStore } from "../shared.ts";
import type { Env } from "./auth.ts";
import * as pulls from "./pulls.ts";
import { type Observation, Transport } from "./transport.ts";
import type { ApiResult, BaseRunInfo, GhAuth, PullInfo, RepoInfo, RunInfo } from "./types.ts";

/** What a GitHubClient may be given beyond its address, login reader and fetch. */
export interface ClientOptions {
  /** The machine-wide store several sessions share their reads through (shared.ts); none: ask GitHub every time. */
  readonly shared?: SharedStore | null;
  /** Test seam for the store's clock. */
  readonly now?: () => number;
  /** Told what each REST answer says about the login. It must not throw; nothing waits on it. */
  readonly observe?: (o: Observation) => void;
  /** The environment the refusals are read from (certificate checks off, an unusable proxy). Default: the process's. */
  readonly env?: Env;
}

/** GitHub's REST and GraphQL APIs, read with the user's login, conditional requests and an optional shared store. */
export class GitHubClient {
  /**
   * How old a stored answer may be and still be used instead of asking GitHub, when a shared store is set. The
   * poller sets it to its own interval, so a path is asked at most once per interval on the whole machine.
   */
  freshMs = 0;
  /** Answers since start, for the event log's heartbeat: 200s, 304s (free) and anything else. */
  readonly requests: Transport["requests"];
  private readonly transport: Transport;

  constructor(
    base: string,
    readAuth: () => Promise<GhAuth>,
    fetchImpl: typeof fetch = fetch,
    options: ClientOptions = {},
  ) {
    this.transport = new Transport({
      base,
      readAuth,
      fetchImpl,
      shared: options.shared ?? null,
      now: options.now ?? Date.now,
      observe: options.observe ?? (() => undefined),
      env: options.env ?? process.env,
    });
    this.requests = this.transport.requests;
  }

  /**
   * The token's OAuth scopes from the last answer's `x-oauth-scopes`, or null when GitHub sent none
   * (a fine-grained token, or before the first answer). A classic token without `repo` cannot see a
   * private repository's PRs, and GitHub says only "404".
   */
  get scopes(): string[] | null {
    return this.transport.scopes;
  }

  set scopes(value: string[] | null) {
    this.transport.scopes = value;
  }

  /** How many paths' ETags and answers this client keeps (tests hold it under a bound). */
  get etagEntries(): number {
    return this.transport.etagEntries;
  }

  /**
   * `x-ratelimit-remaining` from the newest answer any session on this machine got for this login (this one's
   * own without a shared store), or null before the first: the backoff is one for the whole machine.
   */
  get rateRemaining(): number | null {
    return this.transport.restRate()?.remaining ?? null;
  }

  /** `x-ratelimit-limit` of the same answer as rateRemaining: what the remaining is a share of, or null. */
  get rateLimit(): number | null {
    return this.transport.restRate()?.limit ?? null;
  }

  /** When GitHub refills the REST limit (epoch ms), from the newest reading; null when unknown or already past. */
  get rateResetAt(): number | null {
    return this.transport.restRate()?.reset ?? null;
  }

  /** GraphQL's own budget (points), as the newest review read on this machine reported it, or null. */
  get graphqlRemaining(): number | null {
    return this.transport.graphqlRate()?.remaining ?? null;
  }

  /** GraphQL's limit (points), from the same reading as graphqlRemaining, or null. */
  get graphqlLimit(): number | null {
    return this.transport.graphqlRate()?.limit ?? null;
  }

  /** The signed-in login's name ("" when GitHub gives none), read rarely. */
  async viewerLogin(): Promise<ApiResult<string>> {
    return pulls.viewerLogin(this.transport);
  }

  /** The login as it stands now: read again when older than five minutes, or when `fresh`. */
  async login(fresh = false): Promise<GhAuth> {
    return this.transport.login(fresh);
  }

  /**
   * The repository itself: whether GitHub shows it to this login, whether it is a fork, and of which repository
   * (`parent`, or null). With `freshMs` (milliseconds) the machine's sessions share the answer.
   */
  async repoInfo(repo: string, freshMs = 0): Promise<ApiResult<RepoInfo>> {
    return pulls.repoInfo(this.transport, repo, freshMs);
  }

  /** One pull request, as PullInfo. Its body is untrusted text: only a hash of it is kept. */
  getPull(repo: string, pr: number): Promise<ApiResult<PullInfo>> {
    return pulls.getPull(this.transport, repo, pr, this.freshMs);
  }

  /**
   * The open pull request in `repo` whose head is `headOwner`'s branch `branch`: the repository's own owner by
   * default, a fork's owner for a fork's pull request on the repository it was forked from (forks.ts).
   */
  findOpenPull(
    repo: string,
    branch: string,
    headOwner: string = repo.split("/")[0],
  ): Promise<ApiResult<number | null>> {
    return pulls.findOpenPull(this.transport, repo, { owner: headOwner, branch }, this.freshMs);
  }

  /** A repository's open pull requests, newest first, shared between sessions for `freshMs` (scopes.ts). */
  async openPulls(repo: string, freshMs = this.freshMs): Promise<ApiResult<{ pulls: OpenPull[]; full: boolean }>> {
    return pulls.openPulls(this.transport, repo, freshMs);
  }

  /** The pull request's own runs on its head commit: only those on the head's own repository and branch. */
  async runsForSha(
    repo: string,
    sha: string,
    head: { readonly ref: string; readonly repo: string | null },
  ): Promise<ApiResult<RunInfo[]>> {
    return pulls.runsForSha(this.transport, repo, sha, head, this.freshMs);
  }

  /** The latest push runs on a branch: the base branch's health (rules.mjs `baseVerdict`). */
  baseRuns(repo: string, branch: string, freshMs = this.freshMs): Promise<ApiResult<BaseRunInfo[]>> {
    return pulls.baseRuns(this.transport, repo, branch, freshMs);
  }

  /** A run's jobs (jobs.ts), with an ETag through the shared store: an unchanged answer is a 304. */
  runJobs(repo: string, runId: number): Promise<ApiResult<JobInfo[]>> {
    return pulls.runJobs(this.transport, repo, runId, this.freshMs);
  }

  /** A job's annotations, path, line and level only (jobs.ts): a job is a check run, and has the same id. */
  jobAnnotations(repo: string, jobId: number): Promise<ApiResult<Annotation[]>> {
    return pulls.jobAnnotations(this.transport, repo, jobId, this.freshMs);
  }

  /** The names of a run's failed jobs, read through runJobs. */
  async failedJobs(repo: string, runId: number): Promise<ApiResult<string[]>> {
    return pulls.failedJobs(this.transport, repo, runId, this.freshMs);
  }

  /** One pull request's reviews, threads and merge state (reviews.ts), in one GraphQL query. */
  async reviewState(repo: string, pr: number, freshMs = 60_000): Promise<ApiResult<ReviewState>> {
    return pulls.reviewState(this.transport, repo, pr, freshMs);
  }

  /** This login's open review requests (requests.ts): one GraphQL search, shared by every session for `freshMs`. */
  async reviewRequests(freshMs = 120_000): Promise<ApiResult<RequestsReading>> {
    return pulls.reviewRequests(this.transport, freshMs);
  }
}
