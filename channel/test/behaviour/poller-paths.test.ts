// The paths through the poller that no other suite takes, each against the fake GitHub: the default sleep, a notify
// that rejects, a login GitHub refuses part-way through a pass, a review-request search that is put off, and the
// branches of runPoller that need an answer the other suites never give. The poller sleeps only when a test lets it,
// so each test sees one pass at a time.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { after, test } from "node:test";

import { REQUESTS_EVERY_MS, SCOPE_EVERY_MS } from "../../src/cadence.ts";
import type { Config } from "../../src/config.ts";
import type { EventLog } from "../../src/eventlog.ts";
import type { ChannelMessage } from "../../src/format.ts";
import type { GitScope } from "../../src/git.ts";
import { GitHubClient } from "../../src/github/client.ts";
import type { ApiResult, BaseRunInfo, GhAuth } from "../../src/github/types.ts";
import { setQuiet } from "../../src/log.ts";
import { NOT_YOURS_KEPT } from "../../src/poller/branch.ts";
import type { PollerDeps } from "../../src/poller/context.ts";
import { runPoller } from "../../src/poller.ts";
import type { RequestsReading } from "../../src/requests.ts";
import type { ReviewState } from "../../src/reviews.ts";
import { ScopeStore } from "../../src/scopes.ts";
import { Subscriptions } from "../../src/subscriptions.ts";
import { type FakeGitHub, startFakeGitHub } from "../support/fake-github.mjs";

setQuiet(true);
const fakes: FakeGitHub[] = [];
after(async () => {
  for (const f of fakes) await f.close();
});

const SHA = "f".repeat(40);
const TOKEN = "gho_fakeToken123";
const REPO = "acme/widgets";
const OTHER = "acme/api";
const T0 = Date.parse("2026-01-01T00:00:00Z");
const BRANCH: GitScope = { repo: REPO, branch: "feat" };
const SIGNED_IN: GhAuth = { kind: "ok", token: TOKEN, source: "gh" };

async function until(what: string, fn: () => boolean, ms = 5000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Resolves when the poller has ended, and fails when it is still running after `ms`. */
async function ends(done: Promise<void>, ms = 2000) {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the poller was still running after ${ms} ms`)), ms);
  });
  try {
    await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

type Rec = { type: string } & Record<string, unknown>;
type ReadAuth = () => Promise<GhAuth>;

interface Options {
  autoSubscribe?: "pr" | "off";
  pollSeconds?: number;
  reviewRequests?: boolean;
  auth?: GhAuth;
  /** The repositories scoped, every open pull request of each. */
  scoped?: string[];
  /** Run before the first pass, on the fake GitHub and the session's subscriptions. */
  prepare?: (gh: FakeGitHub, subs: Subscriptions) => void;
  /** A client of the test's own, in place of the plain one. */
  client?: (base: string, readAuth: ReadAuth) => GitHubClient;
  /** Run for each message, after it is kept. */
  onNotify?: (message: ChannelMessage, stop: AbortController) => void;
  /** No sleep is handed to the poller: it uses its own. */
  ownSleep?: boolean;
  deps?: Partial<Omit<PollerDeps, "config" | "gh" | "subs" | "signal" | "notify" | "sleep">>;
}

async function start(opts: Options = {}) {
  const gh = await startFakeGitHub({ token: TOKEN });
  fakes.push(gh);
  gh.setPull(REPO, 7, { head: { ref: "feat", sha: SHA } });
  gh.setRuns(REPO, SHA, [{ id: 41, name: "CI", status: "queued" }]);
  const auth: { current: GhAuth } = { current: opts.auth ?? SIGNED_IN };
  const readAuth: ReadAuth = async () => auth.current;
  const client = opts.client ? opts.client(gh.base, readAuth) : new GitHubClient(gh.base, readAuth);
  const subs = new Subscriptions();
  const scopes = new ScopeStore(null);
  for (const repo of opts.scoped ?? []) scopes.add({ kind: "repo", repo, involves: "all", events: "all" });
  opts.prepare?.(gh, subs);
  const config: Config = {
    githubApi: gh.base,
    projectDir: "/nowhere",
    autoSubscribe: opts.autoSubscribe ?? "off",
    pollSeconds: opts.pollSeconds ?? 20,
    eventLogDir: null,
    rateFloor: 200,
    reviewRequests: opts.reviewRequests ?? false,
  };
  const messages: ChannelMessage[] = [];
  const records: Rec[] = [];
  const eventLog: EventLog = { write: (type, fields = {}) => void records.push({ type, ...fields }) };
  const clock = { now: T0 };
  const stop = new AbortController();
  // Each sleep is kept until the test asks for the next pass.
  const sleeps: number[] = [];
  const parked: (() => void)[] = [];
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      sleeps.push(ms);
      parked.push(resolve);
    });
  const done = runPoller({
    config,
    gh: client,
    subs,
    scopes,
    readScope: async () => BRANCH,
    notify: async (m) => {
      messages.push(m);
      opts.onNotify?.(m, stop);
    },
    signal: stop.signal,
    ...(opts.ownSleep ? {} : { sleep }),
    eventLog,
    now: () => clock.now,
    lookEveryMs: () => 0,
    allDoneHoldMs: 0,
    baseEveryMs: 0,
    baseIdleMs: 0,
    reviewEveryMs: 0,
    requestsEveryMs: 0,
    scopeEveryMs: 0,
    scopeLeaveMs: 0,
    ...opts.deps,
  });
  // A test that expects the poller to fail reads `done` itself.
  done.catch(() => undefined);
  let passes = 0;
  return {
    gh,
    client,
    subs,
    scopes,
    auth,
    clock,
    messages,
    records,
    sleeps,
    done,
    signal: stop.signal,
    kinds: () => messages.map((m) => m.meta.kind),
    of: (type: string) => records.filter((r) => r.type === type),
    /** The reads of a repository's open pull requests so far: which repository, and GitHub's status. */
    lists: () =>
      gh.requests
        .filter((r) => r.path.includes("/pulls?state=open"))
        .map((r) => [r.path.slice("/repos/".length, r.path.indexOf("/pulls")), r.status]),
    /** GitHub's status for each request whose path matches. */
    statuses: (pattern: RegExp) => gh.requests.filter((r) => pattern.test(r.path)).map((r) => r.status),
    /** Waits for the first pass to end; called again, lets the poller wake and waits for the next to end. */
    async pass() {
      passes++;
      if (passes > 1) parked.shift()?.();
      await until(`the end of pass ${passes}`, () => sleeps.length >= passes);
    },
    abort: () => stop.abort(),
    async stop() {
      stop.abort();
      for (const wake of parked.splice(0)) wake();
      await done.catch(() => undefined);
    },
  };
}

const listeners = (signal: AbortSignal) => getEventListeners(signal, "abort").length;

// ---- the default sleep ----

test("with no sleep handed in, each pass waits the poll interval before the next and leaves no listener behind", async () => {
  const reads: number[] = [];
  const t = await start({
    ownSleep: true,
    pollSeconds: 0.05,
    deps: {
      // Read once a pass: when each pass began.
      readScope: async () => {
        reads.push(Date.now());
        return BRANCH;
      },
      inOwnHistory: async () => true,
    },
  });
  try {
    await until("four passes", () => reads.length >= 4);
    // A timer may fire a millisecond or two early by the wall clock; never by much.
    for (let i = 1; i < 4; i++) assert.ok(reads[i] - reads[i - 1] >= 45, `pass ${i + 1} began after ${reads}`);
    // Only the sleep in flight listens for the abort: each one that ended took its listener with it.
    assert.ok(listeners(t.signal) <= 1, `${listeners(t.signal)} abort listeners after four passes`);
  } finally {
    await t.stop();
  }
  assert.equal(listeners(t.signal), 0);
});

test("the default sleep ends at once when the signal aborts, and removes its listener", async () => {
  const t = await start({ ownSleep: true, pollSeconds: 3600 });
  try {
    await until("the poller is asleep", () => listeners(t.signal) === 1);
    t.abort();
    await ends(t.done);
    assert.equal(listeners(t.signal), 0);
  } finally {
    await t.stop();
  }
});

test("the default sleep does not wait at all on a signal that has already aborted", async () => {
  // No login: the problem is said, and the poller then sleeps. The session ends while it is being told.
  const t = await start({
    ownSleep: true,
    pollSeconds: 3600,
    auth: { kind: "signed_out" },
    onNotify: (_m, stop) => stop.abort(),
  });
  try {
    await ends(t.done);
    assert.deepEqual(t.kinds(), ["channel_github_setup_needed"]);
    assert.equal(listeners(t.signal), 0);
  } finally {
    await t.stop();
  }
});

// ---- a notify that rejects ----

test("a notify that rejects is logged as an error with its message, and ends the poller with that error", async () => {
  const gone = new Error("the session is gone");
  const t = await start({
    auth: { kind: "signed_out" },
    onNotify: () => {
      throw gone;
    },
  });
  try {
    await assert.rejects(t.done, (error) => error === gone);
    assert.deepEqual(t.records, [
      { type: "problem", kind: "signed_out" },
      {
        type: "event",
        kind: "channel_github_setup_needed",
        repo: null,
        pr: null,
        latency_ms: null,
        outcome: "error",
        error: "the session is gone",
      },
    ]);
    assert.equal(t.sleeps.length, 0, "the poller ended without sleeping");
  } finally {
    await t.stop();
  }
});

// ---- a scope's list answering "no login" ----

test("a scope's list that GitHub refuses the login for is said once, and the scopes after it are not read that pass", async () => {
  const t = await start({
    scoped: [REPO, OTHER],
    // The same token is refused once: GitHub no longer takes this login.
    prepare: (gh) => gh.state.failNext.push({ pattern: /^\/repos\/acme\/widgets\/pulls$/, status: 401, count: 1 }),
  });
  try {
    await t.pass();
    assert.deepEqual(t.lists(), [[REPO, 401]]);
    assert.deepEqual(
      t.messages.map((m) => m.meta),
      [{ kind: "channel_github_setup_needed", problem: "signed_out" }],
    );
    assert.deepEqual(t.of("problem"), [{ type: "problem", kind: "signed_out" }]);
    assert.equal(t.subs.scopeHoldings.size, 0, "nothing was worked out for either scope");
    // The next pass reads both, the refused one first: its next read was not put off.
    await t.pass();
    assert.deepEqual(t.lists(), [
      [REPO, 401],
      [REPO, 200],
      [OTHER, 200],
    ]);
    assert.equal(t.messages.length, 1);
  } finally {
    await t.stop();
  }
});

test("the session ending while a scope is being worked on leaves the scopes after it unread", async () => {
  const t = await start({
    scoped: [REPO, OTHER],
    prepare: (gh) => gh.state.failNext.push({ pattern: /^\/repos\/acme\/widgets\/pulls$/, status: 404, count: 1 }),
    onNotify: (_m, stop) => stop.abort(),
  });
  try {
    await ends(t.done);
    assert.deepEqual(t.kinds(), ["channel_scope_not_visible"]);
    assert.deepEqual(t.lists(), [[REPO, 404]]);
  } finally {
    await t.stop();
  }
});

/** A client whose first `refused` reads of a scope's list answer "no login", and counts how often it is asked. */
class NoLoginForLists extends GitHubClient {
  asked = 0;
  refused = 2;
  override async openPulls(repo: string, freshMs?: number) {
    this.asked++;
    if (this.asked <= this.refused) return { kind: "auth" as const, auth: { kind: "not_installed" as const } };
    return super.openPulls(repo, freshMs);
  }
}

test("a scope's list that answers no login is said and its next read is not scheduled: the very next pass asks again", async () => {
  let client: NoLoginForLists | undefined;
  const t = await start({
    scoped: [REPO],
    // A list that was read is not read again for a minute, and the clock stands still.
    deps: { scopeEveryMs: 60_000 },
    client: (base, readAuth) => {
      client = new NoLoginForLists(base, readAuth);
      return client;
    },
  });
  try {
    await t.pass();
    assert.equal(client?.asked, 1);
    assert.deepEqual(
      t.messages.map((m) => m.meta),
      [{ kind: "channel_github_setup_needed", problem: "not_installed" }],
    );
    assert.deepEqual(t.of("problem"), [{ type: "problem", kind: "not_installed" }]);
    assert.equal(t.subs.scopeHoldings.size, 0, "nothing was worked out for the scope");
    await t.pass();
    assert.equal(client?.asked, 2, "asked again on the very next pass, with no time gone by");
    await t.pass();
    assert.equal(client?.asked, 3);
    assert.equal(t.subs.scopeHoldings.size, 1, "the list was read");
    // The control: a list that was read is scheduled, so the pass after it does not ask.
    await t.pass();
    assert.equal(client?.asked, 3);
  } finally {
    await t.stop();
  }
});

// ---- the review-request search ----

/** A client whose review-request search answers "no login", and counts how often it is asked. */
class NoLoginForRequests extends GitHubClient {
  asked = 0;
  override async reviewRequests(): Promise<ApiResult<RequestsReading>> {
    this.asked++;
    return { kind: "auth", auth: { kind: "not_installed" } };
  }
}

test("a review-request search that answers no login is said once, and is asked again on the next pass", async () => {
  let client: NoLoginForRequests | undefined;
  const t = await start({
    reviewRequests: true,
    client: (base, readAuth) => {
      client = new NoLoginForRequests(base, readAuth);
      return client;
    },
  });
  try {
    await t.pass();
    assert.equal(client?.asked, 1);
    assert.deepEqual(
      t.messages.map((m) => m.meta),
      [{ kind: "channel_github_setup_needed", problem: "not_installed" }],
    );
    assert.deepEqual(t.of("problem"), [{ type: "problem", kind: "not_installed" }]);
    assert.deepEqual(t.of("event"), [
      {
        type: "event",
        kind: "channel_github_setup_needed",
        repo: null,
        pr: null,
        latency_ms: null,
        outcome: "sent",
      },
    ]);
    assert.deepEqual(t.of("api_error"), []);
    await t.pass();
    assert.equal(client?.asked, 2, "the next search was not put off");
    assert.equal(t.messages.length, 1, "the same problem is not said twice");
  } finally {
    await t.stop();
  }
});

const SEARCH = /^\/graphql$/;
const limited = (seconds: number) => ({
  pattern: SEARCH,
  status: 403,
  count: 1,
  headers: { "retry-after": String(seconds) },
  body: { message: "slow down" },
});

test("a rate-limited review-request search is logged, and the next waits as long as GitHub said", async () => {
  const t = await start({ reviewRequests: true, prepare: (gh) => gh.state.failNext.push(limited(7)) });
  try {
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403]);
    assert.deepEqual(t.of("api_error"), [
      {
        type: "api_error",
        result: "retry",
        reason: "GitHub rate limit (HTTP 403)",
        api: "graphql",
        what: "review_requests",
      },
    ]);
    assert.deepEqual(t.messages, []);
    t.clock.now = T0 + 6999;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403], "not asked before GitHub's wait is over");
    t.clock.now = T0 + 7000;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403, 200]);
  } finally {
    await t.stop();
  }
});

test("a rate-limited review-request search waits the search's own interval when that is the longer", async () => {
  const t = await start({
    reviewRequests: true,
    deps: { requestsEveryMs: 60_000 },
    prepare: (gh) => gh.state.failNext.push(limited(7)),
  });
  try {
    await t.pass();
    assert.equal(t.of("api_error").length, 1);
    t.clock.now = T0 + 59_999;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403], "GitHub's seven seconds are over; the interval is not");
    t.clock.now = T0 + 60_000;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403, 200]);
  } finally {
    await t.stop();
  }
});

test("a review-request search GitHub finds nothing in is not logged, and the next waits the interval", async () => {
  const t = await start({
    reviewRequests: true,
    deps: { requestsEveryMs: 60_000 },
    // An answer with errors and no data: the client reads it as not found.
    prepare: (gh) =>
      gh.state.failNext.push({ pattern: SEARCH, status: 200, count: 1, body: { errors: [{ message: "x" }] } }),
  });
  try {
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [200]);
    assert.deepEqual(t.of("api_error"), []);
    assert.deepEqual(t.messages, []);
    t.clock.now = T0 + 59_999;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [200]);
    t.clock.now = T0 + 60_000;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [200, 200]);
  } finally {
    await t.stop();
  }
});

test("with GraphQL's budget nearly spent, review requests are not searched for", async () => {
  // The first search is what tells the session the budget: 100 of 5000 left.
  const t = await start({ reviewRequests: true, prepare: (gh) => gh.setGraphqlRate(100, 5000) });
  try {
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [200]);
    await t.pass();
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [200]);
  } finally {
    await t.stop();
  }
});

test("a review request whose link is not GitHub's is sent and logged without a link", async () => {
  const t = await start({ reviewRequests: true });
  try {
    await t.pass();
    const at = new Date(T0 + 1000).toISOString();
    t.gh.setReviewRequests([
      {
        number: 9,
        url: "http://example.com/acme/api/pull/9",
        repository: { nameWithOwner: OTHER },
        timelineItems: {
          nodes: [
            {
              id: "E1",
              createdAt: at,
              actor: { login: "alice", __typename: "User" },
              requestedReviewer: { __typename: "User", login: "octocat" },
            },
          ],
        },
      },
    ]);
    t.clock.now = T0 + 3000;
    await t.pass();
    assert.deepEqual(t.kinds(), ["review.requested"]);
    assert.equal("url" in t.messages[0].meta, false);
    assert.equal(t.messages[0].content.includes("example.com"), false);
    const rec = t.of("event")[0];
    assert.equal(rec.review_url, null);
    assert.equal(rec.github_at, at);
    assert.equal(rec.latency_ms, 2000);
    assert.equal(rec.outcome, "sent");
  } finally {
    await t.stop();
  }
});

// ---- the intervals nobody hands in ----

/** A client that keeps the age each shared read was asked to accept. */
class Recording extends GitHubClient {
  readonly asked: [string, number | undefined][] = [];
  override async openPulls(repo: string, freshMs?: number) {
    this.asked.push(["openPulls", freshMs]);
    return super.openPulls(repo, freshMs);
  }
  override async reviewRequests(freshMs?: number) {
    this.asked.push(["reviewRequests", freshMs]);
    return super.reviewRequests(freshMs);
  }
}

test("with no intervals handed in, a scope's list is read every minute and review requests every three, each accepting an answer a second younger", async () => {
  let client: Recording | undefined;
  const t = await start({
    reviewRequests: true,
    scoped: [REPO],
    deps: { scopeEveryMs: undefined, requestsEveryMs: undefined },
    client: (base, readAuth) => {
      client = new Recording(base, readAuth);
      return client;
    },
  });
  const names = () => client?.asked.map(([what]) => what);
  try {
    await t.pass();
    assert.deepEqual(client?.asked, [
      ["openPulls", SCOPE_EVERY_MS - 1000],
      ["reviewRequests", REQUESTS_EVERY_MS - 1000],
    ]);
    t.clock.now = T0 + SCOPE_EVERY_MS - 1;
    await t.pass();
    assert.deepEqual(names(), ["openPulls", "reviewRequests"]);
    t.clock.now = T0 + SCOPE_EVERY_MS;
    await t.pass();
    assert.deepEqual(names(), ["openPulls", "reviewRequests", "openPulls"]);
    t.clock.now = T0 + REQUESTS_EVERY_MS - 1;
    await t.pass();
    assert.deepEqual(names(), ["openPulls", "reviewRequests", "openPulls", "openPulls"]);
    t.clock.now = T0 + REQUESTS_EVERY_MS;
    await t.pass();
    // The list was read a millisecond ago, so only the search is due.
    assert.deepEqual(names(), ["openPulls", "reviewRequests", "openPulls", "openPulls", "reviewRequests"]);
  } finally {
    await t.stop();
  }
});

test("the sizes reader answers before the first pass, with no review request kept", async () => {
  let first: Record<string, number> | undefined;
  const t = await start({
    reviewRequests: true,
    deps: {
      sizes: (read) => {
        first = read();
      },
    },
  });
  try {
    assert.equal(first?.requestIds, 0);
    assert.equal(first?.looks, 0);
  } finally {
    await t.stop();
  }
});

// ---- a scope's holdings ----

const other = (gh: FakeGitHub, n: number) =>
  gh.setPull(REPO, n, { head: { ref: `branch-${n}`, sha: n.toString(16).padStart(2, "0").repeat(20) } });
/** The repository's list answers "no open pull requests" from now on, whatever is open. */
const emptyList = (gh: FakeGitHub) =>
  gh.state.failNext.push({ pattern: /^\/repos\/acme\/widgets\/pulls$/, status: 200, count: 1_000_000, body: [] });

test("a held PR that leaves the scope's list while GitHub still calls it open is dropped once the wait is over", async () => {
  const t = await start({ scoped: [REPO], deps: { scopeLeaveMs: 1000 } });
  try {
    await t.pass();
    assert.equal(t.subs.get(REPO, 7)?.source, "scope");
    assert.equal(t.subs.get(REPO, 7)?.last?.state, "open");
    emptyList(t.gh);
    await t.pass();
    t.clock.now = T0 + 999;
    await t.pass();
    assert.ok(t.subs.get(REPO, 7), "held while the wait runs");
    assert.deepEqual(t.of("unsubscribe"), []);
    t.clock.now = T0 + 1000;
    await t.pass();
    assert.equal(t.subs.get(REPO, 7), undefined);
    assert.deepEqual(t.of("unsubscribe"), [
      { type: "unsubscribe", repo: REPO, pr: 7, source: "scope", reason: "scope_left" },
    ]);
    assert.deepEqual(t.messages, [], "it neither merged nor closed: nothing is said");
  } finally {
    await t.stop();
  }
});

test("a scope narrowed to the login's own while GitHub does not say who is signed in keeps what it holds, and says why it adds nothing", async () => {
  const t = await start({ scoped: [REPO] });
  try {
    await t.pass();
    assert.deepEqual(t.subs.scopeHoldings.get(REPO), { held: [7], leftOut: 0, more: false, problem: null });
    t.scopes.add({ kind: "repo", repo: REPO, involves: "mine", events: "all" });
    t.gh.state.failNext.push({ pattern: /^\/user$/, status: 500, count: 1_000_000 });
    await t.pass();
    assert.deepEqual(t.subs.scopeHoldings.get(REPO), {
      held: [7],
      leftOut: 0,
      more: false,
      problem:
        "GitHub did not say which login is signed in, so the scope could not tell which pull requests you opened",
    });
    assert.equal(t.subs.get(REPO, 7)?.source, "scope");
    assert.deepEqual(t.of("unsubscribe"), []);
  } finally {
    await t.stop();
  }
});

test("a scope with no place left holds none, and says so", async () => {
  const t = await start({
    scoped: [REPO],
    deps: { limits: { total: 1 } },
    prepare: (gh, subs) => {
      other(gh, 8);
      other(gh, 9);
      // The session's one place is Claude's own subscription.
      subs.add({ repo: REPO, pr: 7, source: "tool" });
    },
  });
  try {
    await t.pass();
    assert.deepEqual(t.subs.scopeHoldings.get(REPO), { held: [], leftOut: 2, more: false, problem: null });
    assert.deepEqual(t.of("scope_capped"), [{ type: "scope_capped", repo: REPO, held: 0, left_out: 2, total: 1 }]);
    const capped = t.messages.find((m) => m.meta.kind === "channel_scope_capped");
    assert.deepEqual(capped?.meta, { kind: "channel_scope_capped", repo: REPO, held: "0", left_out: "2" });
    assert.match(
      capped?.content ?? "",
      /covers 2 open pull requests .* watches at most 1 in all, so it holds the newest 0 \(none\) and leaves out the 2 older\./,
    );
    assert.equal(t.subs.list().length, 1);
  } finally {
    await t.stop();
  }
});

test("a scope's notice names twenty of the pull requests it holds and counts the rest", async () => {
  const t = await start({
    scoped: [REPO],
    // More places than a session has outside a test: the notice still names twenty.
    deps: { limits: { total: 22 } },
    prepare: (gh) => {
      for (let n = 1; n <= 24; n++) if (n !== 7) other(gh, n);
    },
  });
  try {
    await t.pass();
    const capped = t.messages.find((m) => m.meta.kind === "channel_scope_capped");
    const named = Array.from({ length: 20 }, (_, i) => `#${24 - i}`).join(", ");
    assert.ok(
      capped?.content.includes(`so it holds the newest 22 (${named} and 2 more) and leaves out the 2 older.`),
      capped?.content,
    );
    assert.deepEqual(capped?.meta, { kind: "channel_scope_capped", repo: REPO, held: "22", left_out: "2" });
  } finally {
    await t.stop();
  }
});

const reviewNode = (reviews: Record<string, unknown>[] = []) => ({
  headRefOid: SHA,
  mergeStateStatus: "BLOCKED",
  reviewDecision: "REVIEW_REQUIRED",
  latestOpinionatedReviews: { nodes: reviews },
  reviewThreads: { nodes: [] },
});

// ---- a watched pull request's own reads ----

const watch7 = (_gh: FakeGitHub, subs: Subscriptions) => void subs.add({ repo: REPO, pr: 7, source: "tool" });
const JOBS = /\/actions\/runs\/41\/jobs/;

test("a PR whose runs GitHub fails to list is logged and left unread until the next pass", async () => {
  const t = await start({
    prepare: (gh, subs) => {
      watch7(gh, subs);
      gh.state.failNext.push({ pattern: /\/actions\/runs$/, status: 500, count: 1 });
    },
  });
  try {
    await t.pass();
    assert.deepEqual(t.of("api_error"), [
      { type: "api_error", repo: REPO, pr: 7, result: "retry", reason: "GitHub answered HTTP 500", after_ms: null },
    ]);
    assert.equal(t.subs.get(REPO, 7)?.last, null);
    assert.deepEqual(t.sleeps, [20_000], "an answer that names no wait adds none to the pass's sleep");
    await t.pass();
    assert.equal(t.subs.get(REPO, 7)?.last?.runs.length, 1);
  } finally {
    await t.stop();
  }
});

test("a PR with no author and no head repository is kept without either", async () => {
  const t = await start({
    prepare: (gh, subs) => {
      // As GitHub shows a pull request whose author's account and fork are both gone.
      gh.setPull(REPO, 9, { head: { ref: "gone", sha: "9".repeat(40), repo: null }, user: null });
      subs.add({ repo: REPO, pr: 9, source: "tool" });
    },
  });
  try {
    await t.pass();
    const last = t.subs.get(REPO, 9)?.last;
    assert.equal(last?.state, "open");
    assert.equal(last && "author" in last, false);
    assert.equal(last && "headRepo" in last, false);
    assert.deepEqual(last?.runs, []);
  } finally {
    await t.stop();
  }
});

test("a job read that GitHub refuses the login for is said as a login problem", async () => {
  const t = await start({
    prepare: (gh, subs) => {
      watch7(gh, subs);
      gh.state.failNext.push({ pattern: JOBS, status: 401, count: 1 });
    },
  });
  try {
    await t.pass();
    assert.deepEqual(t.statuses(JOBS), [401]);
    assert.deepEqual(
      t.messages.map((m) => m.meta),
      [{ kind: "channel_github_setup_needed", problem: "signed_out" }],
    );
    assert.deepEqual(t.of("problem"), [{ type: "problem", kind: "signed_out" }]);
    assert.equal(t.subs.get(REPO, 7)?.last?.state, "open", "the PR's own reading is kept");
  } finally {
    await t.stop();
  }
});

test("a job read that fails leaves the PR without a baseline, so the next read is the baseline and not news", async () => {
  let sizes: (() => Record<string, number>) | undefined;
  const t = await start({
    deps: {
      sizes: (read) => {
        sizes = read;
      },
    },
    prepare: (gh, subs) => {
      watch7(gh, subs);
      gh.setRuns(REPO, SHA, [{ id: 41, name: "CI", status: "in_progress" }]);
      gh.setJobs(41, [{ name: "unit tests", status: "completed", conclusion: "failure" }]);
      gh.state.failNext.push({ pattern: JOBS, status: 500, count: 1 });
    },
  });
  try {
    await t.pass();
    assert.deepEqual(t.statuses(JOBS), [500]);
    assert.equal(sizes?.().jobsSeen, 0);
    await t.pass();
    assert.deepEqual(t.statuses(JOBS), [500, 200]);
    assert.equal(sizes?.().jobsSeen, 1);
    assert.equal(t.kinds().includes("ci.job_failed"), false, "the job had failed before the first reading");
  } finally {
    await t.stop();
  }
});

test("a label taken off a PR is logged by its name", async () => {
  const t = await start({
    prepare: (gh, subs) => {
      watch7(gh, subs);
      gh.setPull(REPO, 7, { labels: [{ name: "ci" }, { name: "hold" }] });
    },
  });
  try {
    await t.pass();
    t.gh.setPull(REPO, 7, { labels: [{ name: "ci" }], updated_at: new Date(T0).toISOString() });
    await t.pass();
    assert.deepEqual(t.kinds(), ["pr.labels_changed"]);
    const rec = t.of("event").find((r) => r.kind === "pr.labels_changed");
    assert.deepEqual(rec?.labels_added, []);
    assert.deepEqual(rec?.labels_removed, ["hold"]);
  } finally {
    await t.stop();
  }
});

const failed = (gh: FakeGitHub) =>
  gh.setRuns(REPO, SHA, [{ id: 41, name: "CI", status: "completed", conclusion: "failure" }]);

test("a failure on the user's own PR while GitHub does not say who is signed in is not called the user's own", async () => {
  const t = await start({ autoSubscribe: "pr" });
  try {
    await t.pass();
    assert.equal(t.subs.get(REPO, 7)?.source, "auto");
    failed(t.gh);
    t.gh.state.failNext.push({ pattern: /^\/user$/, status: 500, count: 1_000_000 });
    await t.pass();
    const m = t.messages.find((x) => x.meta.kind === "ci.workflow_failed");
    assert.match(
      m?.content ?? "",
      /Tell the user\. This pull request was not opened by the signed-in GitHub login, .* only if the user asks/,
    );
    assert.equal((m?.content ?? "").includes("offer to fix it"), false);
  } finally {
    await t.stop();
  }
});

test("a failure whose jobs GitHub fails to list is still sent, without any job's name", async () => {
  const t = await start({ autoSubscribe: "pr" });
  try {
    await t.pass();
    failed(t.gh);
    t.gh.setJobs(41, [{ name: "unit tests", conclusion: "failure" }]);
    t.gh.state.failNext.push({ pattern: JOBS, status: 500, count: 1_000_000 });
    await t.pass();
    const m = t.messages.find((x) => x.meta.kind === "ci.workflow_failed");
    assert.ok(m, `no failure among ${t.kinds()}`);
    assert.equal(m.content.includes("unit tests"), false);
    assert.equal(m.content.includes("failed jobs"), false);
    assert.equal(t.of("event").find((r) => r.kind === "ci.workflow_failed")?.outcome, "sent");
  } finally {
    await t.stop();
  }
});

// ---- the branch's pull request ----

test("a branch's PR that GitHub fails to show is neither watched nor refused, and is decided at the next look", async () => {
  const t = await start({
    autoSubscribe: "pr",
    prepare: (gh) => gh.state.failNext.push({ pattern: /\/pulls\/7$/, status: 500, count: 1 }),
  });
  try {
    await t.pass();
    assert.deepEqual(t.subs.list(), []);
    assert.deepEqual(t.messages, []);
    assert.deepEqual(t.of("auto_skipped"), []);
    await t.pass();
    assert.equal(t.subs.get(REPO, 7)?.source, "auto");
    assert.equal(t.of("subscribe").length, 1);
  } finally {
    await t.stop();
  }
});

test("a branch's PR with no author is not the login's: it is not watched, and that is said once", async () => {
  const t = await start({ autoSubscribe: "pr", prepare: (gh) => gh.setPull(REPO, 7, { user: null }) });
  try {
    await t.pass();
    await t.pass();
    assert.deepEqual(t.subs.list(), []);
    assert.deepEqual(t.of("auto_skipped"), [{ type: "auto_skipped", repo: REPO, pr: 7, reason: "not_mine" }]);
    assert.deepEqual(
      t.messages.map((m) => m.meta),
      [{ kind: "channel_pr_not_yours", repo: REPO, pr: "7" }],
    );
  } finally {
    await t.stop();
  }
});

test("past fifty pull requests of other authors the oldest is forgotten, so it is skipped and said again when its branch comes back", async () => {
  const first = 101;
  const last = first + NOT_YOURS_KEPT;
  let branch = `b${first}`;
  const t = await start({
    autoSubscribe: "pr",
    // One pull request per branch, each with no author: none is the login's.
    prepare: (gh) => {
      for (let pr = first; pr <= last; pr++) gh.setPull(REPO, pr, { head: { ref: `b${pr}`, sha: SHA }, user: null });
    },
    deps: { readScope: async () => ({ repo: REPO, branch }) },
  });
  const skipped = () => t.of("auto_skipped").map((r) => r.pr);
  const numbers = Array.from({ length: NOT_YOURS_KEPT + 1 }, (_, i) => first + i);
  try {
    // One more than is kept, each on a pass of its own.
    await t.pass();
    for (const pr of numbers.slice(1)) {
      branch = `b${pr}`;
      await t.pass();
    }
    assert.deepEqual(skipped(), numbers);
    assert.equal(t.messages.length, numbers.length);
    // The control: the newest is still remembered, and is neither skipped nor said a second time.
    branch = `b${last - 1}`;
    await t.pass();
    branch = `b${last}`;
    await t.pass();
    assert.deepEqual(skipped(), numbers);
    // The oldest was forgotten when the fifty-first was kept.
    branch = `b${first}`;
    await t.pass();
    assert.deepEqual(skipped(), [...numbers, first]);
    assert.deepEqual(t.messages.at(-1)?.meta, { kind: "channel_pr_not_yours", repo: REPO, pr: String(first) });
    assert.equal(t.messages.length, numbers.length + 1);
    assert.deepEqual(t.subs.list(), []);
  } finally {
    await t.stop();
  }
});

test("a search for the branch's PR that GitHub refuses the login for is said, and the pass ends there", async () => {
  const t = await start({
    autoSubscribe: "pr",
    prepare: (gh) => gh.state.failNext.push({ pattern: /^\/repos\/acme\/widgets\/pulls$/, status: 401, count: 1 }),
  });
  try {
    await t.pass();
    assert.deepEqual(
      t.messages.map((m) => m.meta),
      [{ kind: "channel_github_setup_needed", problem: "signed_out" }],
    );
    assert.deepEqual(t.of("problem"), [{ type: "problem", kind: "signed_out" }]);
    assert.deepEqual(t.sleeps, [20_000]);
    assert.deepEqual(t.of("heartbeat"), [], "the pass ended before its heartbeat");
    assert.deepEqual(t.subs.list(), []);
    await t.pass();
    assert.equal(t.subs.get(REPO, 7)?.source, "auto");
    assert.equal(t.messages.length, 1);
  } finally {
    await t.stop();
  }
});

test("a folder on a branch with no GitHub remote asks GitHub nothing and watches nothing", async () => {
  const t = await start({ autoSubscribe: "pr", deps: { readScope: async () => ({ repo: null, branch: "feat" }) } });
  try {
    await t.pass();
    await t.pass();
    assert.deepEqual(t.gh.requests, []);
    assert.deepEqual(t.subs.list(), []);
    assert.deepEqual(t.messages, []);
  } finally {
    await t.stop();
  }
});

// ---- a watched pull request's base branch ----

/** A client whose reads of a base branch's runs answer what the test sets, and counts how often it is asked. */
class FailingBase extends GitHubClient {
  asked = 0;
  answer: ApiResult<BaseRunInfo[]> = { kind: "not_found" };
  override async baseRuns(): Promise<ApiResult<BaseRunInfo[]>> {
    this.asked++;
    return this.answer;
  }
}

test("a base read GitHub does not answer is logged with the base and the reason, one GitHub does not show is not, and neither sends anything", async () => {
  let client: FailingBase | undefined;
  const t = await start({
    prepare: (gh, subs) => {
      watch7(gh, subs);
      gh.setPull(REPO, 7, { base: { ref: "main" } });
    },
    client: (base, readAuth) => {
      client = new FailingBase(base, readAuth);
      return client;
    },
  });
  const logged = () => t.of("api_error").filter((r) => "base" in r);
  const failed = { type: "api_error", repo: REPO, base: "main", result: "retry", reason: "GitHub answered HTTP 502" };
  try {
    if (client) client.answer = { kind: "retry", reason: "GitHub answered HTTP 502" };
    await t.pass();
    await until("the base is read", () => (client?.asked ?? 0) >= 1);
    const asked = client?.asked ?? 0;
    assert.deepEqual(logged(), Array(asked).fill(failed));
    if (client) client.answer = { kind: "not_found" };
    await t.pass();
    await t.pass();
    assert.ok((client?.asked ?? 0) > asked, "the base was read again, and GitHub did not show it");
    assert.deepEqual(logged(), Array(asked).fill(failed), "nothing more is logged");
    assert.deepEqual(t.messages, []);
  } finally {
    await t.stop();
  }
});

// ---- a watched pull request's reviews ----

test("a rate-limited review read is logged, keeps the PR's last reading, and waits as long as GitHub said", async () => {
  const t = await start({
    prepare: (gh, subs) => {
      watch7(gh, subs);
      gh.setReviewPull(REPO, 7, reviewNode());
      gh.state.failNext.push(limited(7));
    },
  });
  try {
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403]);
    assert.deepEqual(t.of("api_error"), [
      {
        type: "api_error",
        repo: REPO,
        pr: 7,
        result: "retry",
        reason: "GitHub rate limit (HTTP 403)",
        api: "graphql",
      },
    ]);
    t.clock.now = T0 + 6999;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403], "not read before GitHub's wait is over");
    t.clock.now = T0 + 7000;
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [403, 200]);
    assert.deepEqual(t.messages, [], "the first reading that answers is the baseline");
  } finally {
    await t.stop();
  }
});

// ---- a subscription that ends while GitHub is being asked ----

/** A client that runs `during` once each review read has been answered, before the poller gets the answer. */
class Interrupting extends GitHubClient {
  during: (() => void) | null = null;
  override async reviewState(repo: string, pr: number, freshMs?: number): Promise<ApiResult<ReviewState>> {
    const answer = await super.reviewState(repo, pr, freshMs);
    this.during?.();
    return answer;
  }
}

test("a PR unsubscribed while its reviews were being read gets no review event, and the poller goes on", async () => {
  let client: Interrupting | undefined;
  const t = await start({
    prepare: (gh, subs) => {
      watch7(gh, subs);
      gh.setReviewPull(REPO, 7, reviewNode());
    },
    client: (base, readAuth) => {
      client = new Interrupting(base, readAuth);
      return client;
    },
  });
  try {
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [200], "the baseline review read");
    t.gh.setReviewPull(
      REPO,
      7,
      reviewNode([
        {
          id: "R2",
          state: "CHANGES_REQUESTED",
          submittedAt: new Date(T0).toISOString(),
          authorAssociation: "MEMBER",
          author: { login: "alice", __typename: "User" },
        },
      ]),
    );
    if (client) client.during = () => void t.subs.remove(REPO, 7);
    await t.pass();
    assert.deepEqual(t.statuses(SEARCH), [200, 200]);
    assert.equal(t.subs.get(REPO, 7), undefined);
    assert.equal(t.kinds().includes("pr.changes_requested"), false);
    assert.equal(
      t.of("event").some((r) => r.kind === "pr.changes_requested"),
      false,
    );
    await t.pass();
  } finally {
    await t.stop();
  }
});
