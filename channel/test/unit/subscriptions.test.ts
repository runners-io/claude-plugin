// What a session watches and what it has muted (src/subscriptions.ts), asked of the classes themselves. The tools that
// fill them are in ../behaviour/tools.test.ts, mute.test.ts and caps.test.ts.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Snapshot } from "../../src/events/types.ts";
import { EVENT_KINDS } from "../../src/state.ts";
import {
  AUTO_EVENTS,
  AUTO_QUIET_KINDS,
  keyOf,
  MAX_HOOK_SUBSCRIPTIONS,
  MAX_MUTES,
  MAX_SUBSCRIPTIONS,
  Mutes,
  Subscriptions,
  wants,
} from "../../src/subscriptions.ts";

const REPO = "acme/widgets";

function snapshot(headSha: string): Snapshot {
  return {
    repo: REPO,
    pr: 7,
    state: "open",
    headSha,
    headRef: "feature",
    mergeableState: "clean",
    prUrl: "https://github.com/acme/widgets/pull/7",
    runs: [],
  };
}

test("keyOf is the repository in lower case and the number, so two spellings of a repository are one pull request", () => {
  assert.equal(keyOf("Acme/Widgets", 7), "acme/widgets#7");
  assert.equal(keyOf("acme/widgets", 7), keyOf("ACME/WIDGETS", 7));
  assert.notEqual(keyOf("acme/widgets", 7), keyOf("acme/widgets", 70));
});

test("the automatic watch's kinds and the quiet kinds are every kind between them, with none in both", () => {
  assert.deepEqual([...AUTO_EVENTS, ...AUTO_QUIET_KINDS].sort(), [...EVENT_KINDS].sort());
  assert.deepEqual(
    AUTO_EVENTS.filter((kind) => AUTO_QUIET_KINDS.includes(kind)),
    [],
  );
  for (const quiet of ["ci.workflow_succeeded", "ci.workflow_started", "ci.job_stuck_queued"] as const)
    assert.ok(AUTO_QUIET_KINDS.includes(quiet), quiet);
  for (const heard of ["ci.workflow_failed", "ci.run_all_done", "pr.merged"] as const)
    assert.ok(AUTO_EVENTS.includes(heard), heard);
});

test("the caps: a session watches at most 20, the hook adds at most 5 of them, and 50 mutes are kept", () => {
  assert.equal(MAX_SUBSCRIPTIONS, 20);
  assert.equal(MAX_HOOK_SUBSCRIPTIONS, 5);
  assert.equal(MAX_MUTES, 50);
});

test("add: a tool's watch hears every kind unasked, every other source hears the automatic kinds, and kinds asked for are kept", () => {
  const subs = new Subscriptions();
  assert.equal(subs.add({ repo: REPO, pr: 1, source: "tool" }).events, "all");
  for (const [pr, source] of [
    [2, "auto"],
    [3, "hook"],
    [4, "scope"],
  ] as const)
    assert.deepEqual(subs.add({ repo: REPO, pr, source }).events, new Set(AUTO_EVENTS), source);
  const asked = subs.add({ repo: REPO, pr: 5, source: "auto", events: ["ci.workflow_succeeded"] });
  assert.deepEqual(asked.events, new Set(["ci.workflow_succeeded"]));
  assert.equal(subs.add({ repo: REPO, pr: 6, source: "hook", events: "all" }).events, "all");
  const entry = subs.add({ repo: "Acme/Widgets", pr: 9, source: "tool" });
  assert.deepEqual(
    { key: entry.key, repo: entry.repo, pr: entry.pr, source: entry.source, last: entry.last },
    { key: "acme/widgets#9", repo: "Acme/Widgets", pr: 9, source: "tool", last: null },
  );
});

test("wants: every kind when the watch is for all, else only the kinds it names", () => {
  const subs = new Subscriptions();
  const all = subs.add({ repo: REPO, pr: 1, source: "tool" });
  const some = subs.add({ repo: REPO, pr: 2, source: "tool", events: ["pr.merged", "pr.conflict"] });
  assert.equal(wants(all, "ci.workflow_started"), true);
  assert.equal(wants(some, "pr.merged"), true);
  assert.equal(wants(some, "ci.workflow_failed"), false);
});

test("add replaces by rank: tool over hook over auto over scope, an equal rank replaces, and a lower one changes nothing", () => {
  const order = ["scope", "auto", "hook", "tool"] as const;
  for (const [low, lower] of order.entries()) {
    for (const [high, higher] of order.entries()) {
      const subs = new Subscriptions();
      const first = subs.add({ repo: REPO, pr: 7, source: higher, events: ["pr.merged"] });
      const second = subs.add({ repo: "ACME/widgets", pr: 7, source: lower, events: ["pr.closed"] });
      const kept = subs.get(REPO, 7);
      assert.equal(subs.list().length, 1, `${lower} after ${higher}`);
      if (low < high) {
        assert.equal(second, first, `${lower} must not replace ${higher}`);
        assert.equal(kept, first);
      } else {
        assert.equal(kept, second, `${lower} replaces ${higher}`);
        assert.deepEqual(
          { source: kept?.source, events: kept?.events },
          { source: lower, events: new Set(["pr.closed"]) },
        );
      }
    }
  }
});

test("a replaced watch keeps the state last seen unless the new one brings its own", () => {
  const subs = new Subscriptions();
  const seen = snapshot("1111111");
  subs.add({ repo: REPO, pr: 7, source: "auto" }).last = seen;
  assert.equal(subs.add({ repo: REPO, pr: 7, source: "tool" }).last, seen);
  const newer = snapshot("2222222");
  assert.equal(subs.add({ repo: REPO, pr: 7, source: "tool", last: newer }).last, newer);
  assert.equal(subs.add({ repo: REPO, pr: 7, source: "tool", last: null }).last, newer, "null brings nothing");
});

test("get finds a watch whatever the repository's case, and list gives them in the order they were added", () => {
  const subs = new Subscriptions();
  subs.add({ repo: REPO, pr: 9, source: "tool" });
  subs.add({ repo: "acme/gadgets", pr: 2, source: "tool" });
  subs.add({ repo: REPO, pr: 3, source: "tool" });
  assert.equal(subs.get("ACME/Widgets", 9)?.pr, 9);
  assert.equal(subs.get(REPO, 10), undefined);
  assert.equal(subs.get("acme/other", 9), undefined);
  assert.deepEqual(
    subs.list().map((entry) => entry.key),
    ["acme/widgets#9", "acme/gadgets#2", "acme/widgets#3"],
  );
});

test("remove takes one pull request, a repository's, or all, and answers how many went", () => {
  const filled = () => {
    const subs = new Subscriptions();
    for (const pr of [1, 2, 3]) subs.add({ repo: REPO, pr, source: "tool" });
    subs.add({ repo: "acme/gadgets", pr: 1, source: "tool" });
    return subs;
  };
  const keys = (subs: Subscriptions) => subs.list().map((entry) => entry.key);

  const one = filled();
  assert.equal(one.remove("ACME/widgets", 2), 1);
  assert.deepEqual(keys(one), ["acme/widgets#1", "acme/widgets#3", "acme/gadgets#1"]);
  assert.equal(one.remove(REPO, 2), 0, "it is gone already");

  const repository = filled();
  assert.equal(repository.remove("Acme/Widgets"), 3);
  assert.deepEqual(keys(repository), ["acme/gadgets#1"]);

  const all = filled();
  assert.equal(all.remove(), 4);
  assert.deepEqual(keys(all), []);
});

test("oldestScopeEntry is the lowest-numbered pull request a scope holds, and nothing when no scope holds any", () => {
  const subs = new Subscriptions();
  assert.equal(subs.oldestScopeEntry(), undefined);
  subs.add({ repo: REPO, pr: 1, source: "tool" });
  assert.equal(subs.oldestScopeEntry(), undefined, "a tool's watch is not a scope's to give up");
  for (const pr of [30, 12, 45]) subs.add({ repo: REPO, pr, source: "scope" });
  assert.equal(subs.oldestScopeEntry()?.pr, 12);
});

test("Mutes.add: added once, exists for the same fields in any order of kinds, and full at the cap", () => {
  const mutes = new Mutes();
  assert.equal(mutes.add({ repo: REPO, pr: 7, kinds: new Set(["pr.merged", "pr.closed"] as const) }), "added");
  assert.equal(
    mutes.add({ repo: "ACME/Widgets", pr: 7, kinds: new Set(["pr.closed", "pr.merged"] as const) }),
    "exists",
  );
  assert.equal(mutes.add({ repo: REPO, pr: 7 }), "added", "the whole pull request is another mute");
  assert.equal(mutes.add({ workflow: "lint" }), "added");
  assert.equal(mutes.list().length, 3);
  for (let pr = 100; mutes.list().length < MAX_MUTES; pr++) assert.equal(mutes.add({ repo: REPO, pr }), "added");
  assert.equal(mutes.add({ repo: REPO, pr: 999 }), "full");
  assert.equal(mutes.add({ workflow: "lint" }), "exists", "a mute that is there is not refused as full");
  assert.equal(mutes.list().length, MAX_MUTES);
});

test("Mutes.matching: every field a mute gives must match the change, and the fields it leaves out match anything", () => {
  const change = { repo: REPO, pr: 7, kind: "ci.workflow_failed", workflow: "lint" } as const;
  const matches = (mute: Parameters<Mutes["add"]>[0]) => {
    const mutes = new Mutes();
    mutes.add(mute);
    return mutes.matching(change) === mute;
  };
  assert.equal(new Mutes().matching(change), undefined, "nothing is muted to begin with");
  assert.equal(matches({ repo: "Acme/Widgets", pr: 7 }), true);
  assert.equal(matches({ repo: REPO, pr: 8 }), false);
  assert.equal(matches({ repo: "acme/gadgets", pr: 7 }), false);
  assert.equal(matches({ kinds: new Set(["ci.workflow_failed"] as const) }), true);
  assert.equal(matches({ kinds: new Set(["pr.merged"] as const) }), false);
  assert.equal(matches({ workflow: "lint" }), true);
  assert.equal(matches({ workflow: "Lint" }), false, "a workflow's name is matched exactly");
  assert.equal(matches({ repo: REPO, pr: 7, kinds: new Set(["ci.workflow_failed"] as const), workflow: "lint" }), true);
  assert.equal(matches({ repo: REPO, pr: 7, kinds: new Set(["pr.merged"] as const), workflow: "lint" }), false);
  assert.equal(matches({ repo: REPO, pr: 7, workflow: "test" }), false);
});

test("mutesPr is true only for a mute of the whole pull request, not for one of some of its kinds", () => {
  const mutes = new Mutes();
  mutes.add({ repo: REPO, pr: 7, kinds: new Set(["pr.merged"] as const) });
  assert.equal(mutes.mutesPr(REPO, 7), false);
  mutes.add({ repo: REPO, pr: 7 });
  assert.equal(mutes.mutesPr("ACME/Widgets", 7), true);
  assert.equal(mutes.mutesPr(REPO, 8), false);
});

test("Mutes.remove takes the mute with exactly those fields, and clear takes them all and answers how many", () => {
  const mutes = new Mutes();
  mutes.add({ repo: REPO, pr: 7 });
  mutes.add({ repo: REPO, pr: 7, workflow: "lint" });
  mutes.add({ kinds: new Set(["pr.merged"] as const) });
  assert.equal(mutes.remove({ repo: REPO, pr: 7, workflow: "test" }), false);
  assert.equal(mutes.remove({ repo: REPO, pr: 7, workflow: "lint" }), true);
  assert.equal(mutes.remove({ repo: REPO, pr: 7, workflow: "lint" }), false, "it is gone already");
  assert.equal(mutes.mutesPr(REPO, 7), true, "the other mute of the pull request stays");
  assert.equal(mutes.clear(), 2);
  assert.deepEqual(mutes.list(), []);
  assert.equal(mutes.clear(), 0);
});

test("endBranchMutes ends only the mutes made until the branch changes", () => {
  const mutes = new Mutes();
  mutes.add({ repo: REPO, pr: 7, untilBranchChange: true });
  mutes.add({ repo: REPO, pr: 8 });
  mutes.endBranchMutes();
  assert.deepEqual(mutes.list(), [{ repo: REPO, pr: 8 }]);
});

test("endScopeMutes ends the mutes left under a scope that are over, answers how many, and touches no other mute", () => {
  const mutes = new Mutes();
  mutes.add({ repo: REPO, pr: 7, whileScoped: true });
  mutes.add({ repo: REPO, pr: 8, whileScoped: true });
  mutes.add({ repo: REPO, pr: 9 });
  const asked: string[] = [];
  const ended = mutes.endScopeMutes((repo, pr) => {
    asked.push(`${repo}#${pr}`);
    return pr !== 8;
  });
  assert.equal(ended, 1);
  assert.deepEqual(asked, ["acme/widgets#7", "acme/widgets#8"], "a mute a scope did not leave is not asked about");
  assert.deepEqual(mutes.list(), [
    { repo: REPO, pr: 8, whileScoped: true },
    { repo: REPO, pr: 9 },
  ]);
});
