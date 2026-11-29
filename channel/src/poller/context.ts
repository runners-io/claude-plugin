/**
 * What every part of the poller is handed: the session's lists, GitHub, the clock, the event log, the send path and
 * the intervals. Built once, by runPoller.
 */
import {
  JOB_READS_FLOOR,
  lookEveryMs,
  PENDING_WINDOW_MS,
  type Phase,
  REQUESTS_EVERY_MS,
  REVIEW_EVERY_MS,
  ratePressure,
  SCOPE_EVERY_MS,
  SCOPE_LEAVE_MS,
} from "../cadence.ts";
import type { Config } from "../config.ts";
import { type EventLog, NO_EVENT_LOG } from "../eventlog.ts";
import { ForkParents } from "../forks.ts";
import { type ChannelMessage, setupMessage } from "../format.ts";
import type { GitScope } from "../git.ts";
import type { GitHubClient } from "../github/client.ts";
import type { GhProblem } from "../github/types.ts";
import type { HookRequest } from "../hookrequests.ts";
import { log } from "../log.ts";
import { BASE_EVERY_MS, BASE_IDLE_MS } from "../rules.mjs";
import type { ScopeStore } from "../scopes.ts";
import type { Change } from "../state.ts";
import type { Entry, Subscriptions } from "../subscriptions.ts";
import { DEFAULT_LIMITS, type Limits } from "./limits.ts";
import { createLooks, type Looks } from "./looks.ts";
import { createOutbox, messageFor, type Outbox, type Send } from "./outbox.ts";
import type { Part } from "./part.ts";

/** What the poller needs from outside. Most optional fields are test seams, or have the default their comment names. */
export interface PollerDeps {
  readonly config: Config;
  readonly gh: GitHubClient;
  readonly subs: Subscriptions;
  readonly readScope: () => Promise<GitScope>;
  readonly notify: (message: ChannelMessage) => Promise<void>;
  readonly signal: AbortSignal;
  /** Test seam. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The durable record (eventlog.ts); none by default. */
  readonly eventLog?: EventLog;
  /** How often the event log gets a heartbeat; five minutes by default. */
  readonly heartbeatMs?: number;
  /**
   * Whether a commit is the session's work tree's HEAD or behind it (git.ts `inOwnHistory`). A new head that is not
   * was pushed by someone else and is `pr.head_moved`. Asked only for PRs in the session's own repository.
   */
  readonly inOwnHistory?: (sha: string) => Promise<boolean | null>;
  /**
   * The clone's `refs/remotes/origin/<b>` for each branch (git.ts `readPushed`), in one local git read: a change is the
   * session's own push to that PR, from its folder or any git worktree of it. Asked only for open watched PRs in the
   * session's own repository; never a GitHub request.
   */
  readonly readPushed?: (branches: readonly string[]) => Promise<ReadonlyMap<string, string | null> | null>;
  /** How often each watched base branch is read while one of its PRs is busy; a minute by default. */
  readonly baseEveryMs?: number;
  /** How often a base branch is read while all its PRs have settled; ten minutes by default. */
  readonly baseIdleMs?: number;
  /** Test seam: the clock the cadence runs on. */
  readonly now?: () => number;
  /** Test seam: how often a PR in a phase is looked at (cadence.ts); `() => 0` looks at every PR every pass. */
  readonly lookEveryMs?: (phase: Phase, pollMs: number, quietLooks: number) => number;
  /** How often a watched open PR's reviews are read (cadence.ts REVIEW_EVERY_MS); tests set 0. */
  readonly reviewEveryMs?: number;
  /** How often this login's review requests are searched, when on (cadence.ts REQUESTS_EVERY_MS); tests set 0. */
  readonly requestsEveryMs?: number;
  /** This project's scopes (scopes.ts); none: no repository is watched as a whole. */
  readonly scopes?: ScopeStore;
  /** How often a scope's list of open pull requests is read (cadence.ts SCOPE_EVERY_MS); tests set 0. */
  readonly scopeEveryMs?: number;
  /** Ms a held pull request that left the open list is kept, to report its end (SCOPE_LEAVE_MS); tests set 0. */
  readonly scopeLeaveMs?: number;
  /**
   * Which repository the clone was forked from (forks.ts): the branch's pull request is looked for there first. One of
   * its own by default; main.ts hands the tools the same one, so GitHub is asked about a repository once.
   */
  readonly parents?: ForkParents;
  /** PRs the PostToolUse hook handed over since the last pass (hookrequests.ts takeRequests); none by default. */
  readonly takeHookRequests?: () => readonly HookRequest[];
  readonly limits?: Partial<typeof DEFAULT_LIMITS>;
  /**
   * How long a head is watched before ci.run_all_done or pr.ready_to_merge may be said for it (cadence.ts
   * PENDING_WINDOW_MS by default): a fast workflow can finish before a slow one has registered. Tests set 0.
   */
  readonly allDoneHoldMs?: number;
  /** Test seam: handed, once, a reader of how many entries each long-lived map holds, so a test can bound them. */
  readonly sizes?: (read: () => Record<string, number>) => void;
}

/** The event log gets a heartbeat this often, so a quiet session can be told from a stopped one. */
const HEARTBEAT_MS = 5 * 60_000;

/** How often each thing is read, in ms: the deps' own, or the default each names. */
export interface Intervals {
  readonly baseEveryMs: number;
  readonly baseIdleMs: number;
  readonly reviewEveryMs: number;
  readonly requestsEveryMs: number;
  readonly scopeEveryMs: number;
  readonly scopeLeaveMs: number;
  readonly allDoneHoldMs: number;
  readonly heartbeatMs: number;
}

/** What the parts of the poller share. */
export interface PollerContext {
  /** As runPoller was given them: the seams a single part reads are read from here. */
  readonly deps: PollerDeps;
  readonly config: Config;
  readonly gh: GitHubClient;
  readonly subs: Subscriptions;
  readonly signal: AbortSignal;
  /** The durable record, or one that writes nothing. */
  readonly events: EventLog;
  readonly now: () => number;
  readonly limits: Limits;
  readonly every: Intervals;
  /** How often a PR in a phase is looked at (cadence.ts). */
  readonly lookEvery: (phase: Phase, pollMs: number, quietLooks: number) => number;
  /** One memory of which repository the clone was forked from. */
  readonly parents: ForkParents;
  readonly outbox: Outbox;
  readonly looks: Looks;
  readonly send: Send;
  /** The message for a change (outbox.ts `messageFor`). */
  message(change: Change): Promise<ChannelMessage>;
  /** Says once that GitHub gave no usable login, until a read works again. */
  problem(p: GhProblem): Promise<void>;
  /** A read worked: the next login problem is news again. */
  loginWorks(): void;
  /** Ends a subscription, records why, and drops the state kept for it. */
  unsubscribe(e: Entry, reason: string): void;
  /** The rate limit's back-off, from the newest reading any session on this machine got (cadence.ts). */
  pressure(): { stretch: number; pause: boolean };
  /**
   * At or below JOB_READS_FLOOR requests left (cadence.ts), no jobs and no annotations are read until GitHub's reset.
   * A run's failure is still sent, without its failed jobs' names.
   */
  atJobFloor(): boolean;
  /** Adds a part whose state `forgetEnded` bounds and `sizes` measures. */
  keep(part: Part): void;
  /** How many entries each map of every part holds, by the map's name. */
  sizes(): Record<string, number>;
  /**
   * The one place a PR's state is dropped: every part loses each PR no longer watched, however its subscription
   * ended. Run when the poller ends a subscription, and at the start and end of every pass, so the maps stay bounded.
   */
  forgetEnded(): void;
}

function intervals(deps: PollerDeps): Intervals {
  const baseEveryMs = deps.baseEveryMs ?? BASE_EVERY_MS;
  return {
    baseEveryMs,
    baseIdleMs: Math.max(baseEveryMs, deps.baseIdleMs ?? BASE_IDLE_MS),
    reviewEveryMs: deps.reviewEveryMs ?? REVIEW_EVERY_MS,
    requestsEveryMs: deps.requestsEveryMs ?? REQUESTS_EVERY_MS,
    scopeEveryMs: deps.scopeEveryMs ?? SCOPE_EVERY_MS,
    scopeLeaveMs: deps.scopeLeaveMs ?? SCOPE_LEAVE_MS,
    allDoneHoldMs: deps.allDoneHoldMs ?? PENDING_WINDOW_MS,
    heartbeatMs: deps.heartbeatMs ?? HEARTBEAT_MS,
  };
}

/** The context for one run of the poller. */
export function createContext(deps: PollerDeps): PollerContext {
  const { config, gh, subs, signal } = deps;
  const now = deps.now ?? Date.now;
  const events = deps.eventLog ?? NO_EVENT_LOG;
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const every = intervals(deps);
  const outbox = createOutbox({ notify: deps.notify, events, subs, now, limits });
  const looks = createLooks(now, every.allDoneHoldMs);
  const parts: Part[] = [outbox, looks];
  let saidProblem: GhProblem["kind"] | null = null;
  const forgetEnded = () => {
    const watched = new Set(subs.list().map((e) => e.key));
    for (const part of parts) part.forget(watched);
  };
  return {
    deps,
    config,
    gh,
    subs,
    signal,
    events,
    now,
    limits,
    every,
    lookEvery: deps.lookEveryMs ?? lookEveryMs,
    parents: deps.parents ?? new ForkParents(gh, now),
    outbox,
    looks,
    send: outbox.send,
    message: (change) => messageFor(gh, change),
    problem: async (p) => {
      if (saidProblem === p.kind) return;
      saidProblem = p.kind;
      log(`no usable GitHub login: ${p.kind}`);
      events.write("problem", { kind: p.kind });
      await outbox.send(setupMessage(p), null);
    },
    loginWorks: () => {
      saidProblem = null;
    },
    unsubscribe: (e, reason) => {
      subs.remove(e.repo, e.pr);
      events.write("unsubscribe", { repo: e.repo, pr: e.pr, source: e.source, reason });
      forgetEnded();
    },
    pressure: () => ratePressure(gh.rateRemaining, gh.rateLimit),
    atJobFloor: () => gh.rateRemaining !== null && gh.rateRemaining <= JOB_READS_FLOOR,
    keep: (part) => {
      parts.push(part);
    },
    sizes: () => Object.assign({}, ...parts.map((part) => part.size())),
    forgetEnded,
  };
}
