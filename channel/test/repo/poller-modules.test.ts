// The poller is src/poller.ts, which puts together a loop, a send path and one module per thing watched. These hold
// every name callers import to the one module that defines it, and the shape every watcher has.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../../src/config.ts";
import { GitHubClient } from "../../src/github/client.ts";
import * as branch from "../../src/poller/branch.ts";
import { createContext, type PollerDeps } from "../../src/poller/context.ts";
import * as handovers from "../../src/poller/handovers.ts";
import * as limits from "../../src/poller/limits.ts";
import * as outbox from "../../src/poller/outbox.ts";
import * as snapshot from "../../src/poller/snapshot.ts";
import * as entry from "../../src/poller.ts";
import * as readSnapshot from "../../src/read-snapshot.ts";
import { Subscriptions } from "../../src/subscriptions.ts";
import * as bases from "../../src/watchers/bases.ts";
import * as jobs from "../../src/watchers/jobs.ts";
import * as requests from "../../src/watchers/requests.ts";
import * as reviews from "../../src/watchers/reviews.ts";
import * as scope from "../../src/watchers/scope.ts";

/** A context no part of which is ever run: GitHub is never asked. */
function context() {
  const config: Config = {
    githubApi: "http://127.0.0.1:9",
    projectDir: "/nowhere",
    autoSubscribe: "off",
    pollSeconds: 20,
    eventLogDir: null,
    rateFloor: 200,
    reviewRequests: false,
  };
  const deps: PollerDeps = {
    config,
    gh: new GitHubClient(config.githubApi, async () => ({ kind: "signed_out" })),
    subs: new Subscriptions(),
    readScope: async () => ({ repo: null, branch: null }),
    notify: async () => {},
    signal: new AbortController().signal,
  };
  return createContext(deps);
}

test("every name the poller's callers import is exported by exactly one module, and src/poller.ts forwards none", () => {
  const modules: Record<string, Record<string, unknown>> = {
    bases,
    branch,
    entry,
    handovers,
    jobs,
    limits,
    outbox,
    readSnapshot,
    requests,
    reviews,
    scope,
    snapshot,
  };
  const homes: Record<string, string> = {
    CARRY_BASE_RUN_MS: "bases",
    DEFAULT_LIMITS: "limits",
    HOOK_NEW_MS: "handovers",
    NOT_FOUND_LIMIT: "snapshot",
    NOT_YOURS_KEPT: "branch",
    SESSION_EVENTS_PER_HOUR: "limits",
    THROTTLE_EXEMPT_KINDS: "outbox",
    fetchSnapshot: "readSnapshot",
    githubTime: "outbox",
    runPoller: "entry",
  };
  for (const [name, home] of Object.entries(homes)) {
    const found = Object.keys(modules).filter((module) => name in modules[module]);
    assert.deepEqual(found, [home], `${name} is exported by ${found.join(", ") || "no module"}`);
  }
  assert.deepEqual(Object.keys(entry), ["runPoller"]);
  assert.equal(typeof entry.runPoller, "function");
  assert.equal(typeof outbox.githubTime, "function");
  assert.equal(typeof readSnapshot.fetchSnapshot, "function");
  assert.equal(snapshot.NOT_FOUND_LIMIT, 3);
  assert.equal(handovers.HOOK_NEW_MS, 15 * 60_000);
  assert.equal(branch.NOT_YOURS_KEPT, 50);
  assert.equal(limits.SESSION_EVENTS_PER_HOUR, 120);
  assert.equal(bases.CARRY_BASE_RUN_MS, 24 * 60 * 60_000);
  assert.equal(limits.DEFAULT_LIMITS.sessionEvents, limits.SESSION_EVENTS_PER_HOUR);
  assert.ok(outbox.THROTTLE_EXEMPT_KINDS.includes("ci.run_all_done"));
});

test("each watcher module exports create, and what it returns has tick, forget and size", () => {
  const ctx = context();
  const watchers = { scope, reviews, jobs, requests, bases };
  const sized: string[] = [];
  for (const [name, module] of Object.entries(watchers)) {
    assert.equal(typeof module.create, "function", `${name} exports create`);
    const watcher = module.create(ctx);
    for (const method of ["tick", "forget", "size"] as const)
      assert.equal(typeof watcher[method], "function", `${name}'s watcher has ${method}`);
    const size = watcher.size();
    for (const [map, entries] of Object.entries(size)) assert.equal(entries, 0, `${name} starts with no ${map}`);
    sized.push(...Object.keys(size));
    // Forgetting with nothing watched and nothing kept is a no-op, never a throw.
    watcher.forget(new Set());
    assert.deepEqual(watcher.size(), size);
  }
  assert.deepEqual(sized.sort(), ["bases", "discovered", "jobsSeen", "leaving", "requestIds", "reviews"]);
});

test("the sizes seam names the same maps it named before the split, in the same order", async () => {
  let read: (() => Record<string, number>) | undefined;
  const stop = new AbortController();
  stop.abort();
  const ctx = context();
  await entry.runPoller({
    ...ctx.deps,
    signal: stop.signal,
    sizes: (r) => {
      read = r;
    },
  });
  const names = Object.keys(read?.() ?? {});
  assert.deepEqual(names, [
    "startedFor",
    "sentAt",
    "misses",
    "looks",
    "fastUntil",
    "reviews",
    "jobsSeen",
    "hookSeenAt",
    "held",
    "leaving",
    "discovered",
    "notYours",
    "bases",
    "requestIds",
    "etagEntries",
  ]);
  for (const [name, entries] of Object.entries(read?.() ?? {})) assert.equal(entries, 0, name);
});
