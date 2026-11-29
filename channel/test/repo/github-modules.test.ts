// The GitHub client is four modules with one job each (src/github/). These hold every name callers import to the one
// module that defines it, each module's own exports, and the rate-limit waits.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import * as names from "../../../lib/github-names.mjs";
import type { Runner, RunResult } from "../../src/github/auth.ts";
import * as auth from "../../src/github/auth.ts";
import type { ClientOptions } from "../../src/github/client.ts";
import * as client from "../../src/github/client.ts";
import * as pulls from "../../src/github/pulls.ts";
import type { Observation, Observed } from "../../src/github/transport.ts";
import * as transport from "../../src/github/transport.ts";
import type { ApiResult, BaseRunInfo, GhAuth, GhProblem, PullInfo, RepoInfo, RunInfo } from "../../src/github/types.ts";

/** Every type callers import from the client's modules: this file stops compiling when one goes. */
export type EntryTypes = [
  ApiResult<BaseRunInfo | PullInfo | RepoInfo | RunInfo>,
  ClientOptions,
  GhAuth,
  GhProblem,
  Observation,
  Observed,
  Runner,
  RunResult,
];

const functionsOf = (module: Record<string, unknown>): string[] =>
  Object.keys(module)
    .filter((name) => typeof module[name] === "function")
    .sort();

test("every value callers import is exported by exactly one module, and no file forwards them", () => {
  const modules: Record<string, Record<string, unknown>> = { auth, client, pulls, transport, names };
  const homes: Record<string, string> = {
    CONCLUSIONS: "pulls",
    ETAG_CACHE_MAX: "transport",
    GitHubClient: "client",
    RUN_STATUSES: "pulls",
    isId: "names",
    loginHost: "names",
    readGhAuth: "auth",
  };
  for (const [name, home] of Object.entries(homes)) {
    const found = Object.keys(modules).filter((module) => name in modules[module]);
    assert.deepEqual(found, [home], `${name} is exported by ${found.join(", ") || "no module"}`);
  }
  assert.equal(existsSync(new URL("../../src/github.ts", import.meta.url)), false, "src/github.ts is back");
});

test("github/auth.ts reads the login", () => {
  assert.deepEqual(functionsOf(auth), ["CachedLogin", "readGhAuth", "runCommand", "tokenVariables"]);
});

test("github/transport.ts is one request and its answer", () => {
  assert.deepEqual(functionsOf(transport), [
    "Transport",
    "coreRate",
    "oauthScopes",
    "rateLimitWait",
    "secondaryLimitWait",
  ]);
  assert.equal(transport.ETAG_CACHE_MAX, 500);
});

test("github/pulls.ts holds the readings and the checks of a stored value", () => {
  assert.deepEqual(functionsOf(pulls), [
    "baseRuns",
    "failedJobs",
    "findOpenPull",
    "getPull",
    "jobAnnotations",
    "openPulls",
    "repoInfo",
    "reviewRequests",
    "reviewState",
    "runJobs",
    "runsForSha",
    "toPull",
    "viewerLogin",
  ]);
  assert.deepEqual(Object.keys(pulls.STORED).sort(), ["baseRuns", "jobs", "prNumber", "repo", "runs"]);
});

test("github/client.ts is the GitHubClient, with the methods and getters callers use", () => {
  assert.deepEqual(functionsOf(client), ["GitHubClient"]);
  assert.deepEqual(Object.getOwnPropertyNames(client.GitHubClient.prototype).sort(), [
    "baseRuns",
    "constructor",
    "etagEntries",
    "failedJobs",
    "findOpenPull",
    "getPull",
    "graphqlLimit",
    "graphqlRemaining",
    "jobAnnotations",
    "login",
    "openPulls",
    "rateLimit",
    "rateRemaining",
    "rateResetAt",
    "repoInfo",
    "reviewRequests",
    "reviewState",
    "runJobs",
    "runsForSha",
    "scopes",
    "viewerLogin",
  ]);
  const made = new client.GitHubClient("https://api.github.com/", async () => ({ kind: "signed_out" }));
  assert.equal(made.freshMs, 0);
  assert.equal(made.scopes, null);
  assert.deepEqual(made.requests, { ok: 0, not_modified: 0, other: 0, shared: 0, graphql: 0 });
});

test("which token variable serves which host", () => {
  const cases: [string, Record<string, string>, string[]][] = [
    ["github.com", {}, ["GH_TOKEN", "GITHUB_TOKEN"]],
    ["github.com", { GH_HOST: "ghe.example.com" }, ["GH_TOKEN", "GITHUB_TOKEN"]],
    ["ghe.example.com", { GH_HOST: " GHE.example.com " }, ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"]],
    ["ghe.example.com", { GH_HOST: "other.example.com" }, []],
    ["ghe.example.com", {}, []],
  ];
  for (const [host, env, names] of cases) assert.deepEqual(auth.tokenVariables(host, env), names, host);
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const epochSeconds = (fromNowMs: number): string => String(Math.floor((Date.now() + fromNowMs) / 1000));

test("how long a rate-limited answer says to wait", () => {
  const cases: [string, Record<string, string>, number | undefined][] = [
    ["no rate-limit header: not a rate limit", {}, undefined],
    ["requests left: not a rate limit", { "x-ratelimit-remaining": "12" }, undefined],
    ["retry-after, in seconds", { "retry-after": "30" }, 30_000],
    ["retry-after of zero", { "retry-after": "0" }, 0],
    ["retry-after is held to an hour", { "retry-after": "86400" }, HOUR],
    ["retry-after comes before the reset", { "retry-after": "5", "x-ratelimit-remaining": "0" }, 5000],
    ["a retry-after that is no number falls through", { "retry-after": "soon" }, undefined],
    ["none left and no reset: a minute", { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "soon" }, MINUTE],
    ["a reset already past: a second", { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1" }, 1000],
    [
      "a reset far away is held to an hour",
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": epochSeconds(5 * HOUR) },
      HOUR,
    ],
  ];
  for (const [name, headers, wait] of cases) assert.equal(transport.rateLimitWait(new Headers(headers)), wait, name);
});

test("a reset a few minutes away is waited for, to the second", () => {
  const headers = new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": epochSeconds(10 * MINUTE) });
  const wait = transport.rateLimitWait(headers);
  assert.ok(wait !== undefined && wait > 10 * MINUTE - 2000 && wait <= 10 * MINUTE, String(wait));
});

test("the secondary limit is read from the body's message, and leaves the body readable", async () => {
  const cases: [string, string, number | undefined][] = [
    ["a secondary rate limit", JSON.stringify({ message: "You have exceeded a secondary rate limit." }), MINUTE],
    ["any case", JSON.stringify({ message: "API Rate Limit exceeded" }), MINUTE],
    ["another refusal", JSON.stringify({ message: "Resource not accessible by personal access token" }), undefined],
    ["a message that is no string", JSON.stringify({ message: 429 }), undefined],
    ["a body that is not JSON", "<html>rate limit</html>", undefined],
  ];
  for (const [name, body, wait] of cases) {
    const res = new Response(body, { status: 403 });
    assert.equal(await transport.secondaryLimitWait(res), wait, name);
    assert.equal(await res.text(), body, name);
  }
});

test("the REST rate reading an answer carries", () => {
  const cases: [string, Record<string, string>, ReturnType<typeof transport.coreRate>][] = [
    ["no header", {}, null],
    ["not a number", { "x-ratelimit-remaining": "many" }, null],
    ["another resource's budget", { "x-ratelimit-remaining": "9", "x-ratelimit-resource": "search" }, null],
    ["remaining alone", { "x-ratelimit-remaining": "9" }, { remaining: 9, at: 7 }],
    [
      "the limit, and the reset in milliseconds",
      {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-resource": "core",
        "x-ratelimit-limit": "5000",
        "x-ratelimit-reset": "1700000000",
      },
      { remaining: 0, at: 7, limit: 5000, reset: 1_700_000_000_000 },
    ],
  ];
  for (const [name, headers, reading] of cases)
    assert.deepEqual(transport.coreRate(new Headers(headers), 7), reading, name);
});

test("the token's scopes: null without the header, a list with it", () => {
  assert.equal(transport.oauthScopes(new Headers()), null);
  assert.deepEqual(transport.oauthScopes(new Headers({ "x-oauth-scopes": "" })), []);
  assert.deepEqual(transport.oauthScopes(new Headers({ "x-oauth-scopes": "repo, workflow ,," })), ["repo", "workflow"]);
});

test("a pull request's optional fields are absent, never undefined, and its body is kept only as a hash", () => {
  const bare = pulls.toPull({ number: 7, body: "secret text" });
  assert.deepEqual(Object.keys(bare), [
    "number",
    "state",
    "merged",
    "headSha",
    "headRef",
    "headRepo",
    "mergeableState",
    "mergeStatus",
    "htmlUrl",
    "bodyHash",
  ]);
  assert.match(String(bare.bodyHash), /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(bare).includes("secret"));
  const full = pulls.toPull({
    number: 7,
    state: "closed",
    merged_at: "2026-01-02T00:00:00Z",
    closed_at: "2026-01-03T00:00:00Z",
    mergeable: false,
    mergeable_state: "draft",
    draft: true,
    labels: [{ name: "b" }, { name: "a" }, {}],
    user: { login: "alice" },
    base: { ref: "main" },
  });
  assert.equal(full.closedAt, "2026-01-02T00:00:00Z");
  assert.equal(full.merged, true);
  assert.equal(full.mergeableState, "dirty");
  assert.equal(full.mergeStatus, "draft");
  assert.deepEqual(full.labels, ["a", "b"]);
  assert.deepEqual(Object.keys(full).slice(9), ["closedAt", "author", "baseRef", "draft", "labels", "bodyHash"]);
});
