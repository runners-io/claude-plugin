// The event registry is the one list of event kinds: every other list is read off it, and no row is half-filled.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { EVENT_GROUPS, EVENTS, eventOf } from "../../src/events/registry.ts";
import type { Snapshot } from "../../src/events/types.ts";
import { toMessage } from "../../src/format.ts";
import { githubTime, THROTTLE_EXEMPT_KINDS } from "../../src/poller/outbox.ts";
import { type Change, EVENT_KINDS, isEventKind } from "../../src/state.ts";
import { AUTO_EVENTS, AUTO_QUIET_KINDS } from "../../src/subscriptions.ts";

const snapshot: Snapshot = {
  repo: "acme/widgets",
  pr: 7,
  state: "open",
  headSha: "0123456789abcdef0123456789abcdef01234567",
  headRef: "fix-login",
  mergeableState: "clean",
  prUrl: "https://github.com/acme/widgets/pull/7",
  runs: [],
};

test("every kind has exactly one entry, and the table is not empty", () => {
  assert.ok(EVENTS.length >= 25, `${EVENTS.length} entries`);
  const kinds = EVENTS.map((e) => e.kind);
  assert.equal(new Set(kinds).size, kinds.length, "no kind twice");
  assert.deepEqual([...EVENT_KINDS], kinds, "EVENT_KINDS is the table's kinds, in the table's order");
  for (const kind of EVENT_KINDS) {
    assert.equal(EVENTS.filter((e) => e.kind === kind).length, 1, kind);
    assert.equal(eventOf(kind).kind, kind);
    assert.ok(isEventKind(kind), kind);
  }
  assert.equal(isEventKind("ci.no_such_kind"), false);
});

test("no entry names an unknown group, every group has a kind, and a kind's prefix is a group's name", () => {
  const groups: readonly string[] = EVENT_GROUPS;
  assert.equal(new Set(groups).size, groups.length, "no group twice");
  for (const e of EVENTS) assert.ok(groups.includes(e.group), `${e.kind}: group ${e.group}`);
  for (const group of groups)
    assert.ok(
      EVENTS.some((e) => e.group === group),
      `no kind in ${group}`,
    );
  // A kind is named `<family>.<what>`; the review kinds are named pr.* because they are about a pull request.
  for (const e of EVENTS) {
    const prefix = e.kind.split(".")[0];
    assert.ok(groups.includes(prefix), `${e.kind}: prefix ${prefix}`);
    if (e.group !== "review") assert.equal(e.group, prefix, e.kind);
    else assert.equal(prefix, "pr", e.kind);
  }
});

test("AUTO_QUIET_KINDS is the entries flagged autoQuiet, in the order of their places", () => {
  const flagged = EVENTS.filter((e) => e.autoQuiet !== false);
  assert.ok(flagged.length > 0, "some kind is quiet");
  assert.deepEqual([...AUTO_QUIET_KINDS].sort(), flagged.map((e) => e.kind).sort());
  const places = AUTO_QUIET_KINDS.map((kind) => eventOf(kind).autoQuiet);
  assert.deepEqual(
    places,
    flagged.map((_, i) => i + 1),
    "the places are 1..n with none twice",
  );
  // What the automatic watch pushes is every other kind.
  assert.deepEqual(
    [...AUTO_EVENTS],
    EVENTS.filter((e) => e.autoQuiet === false).map((e) => e.kind),
  );
});

test("THROTTLE_EXEMPT_KINDS is the entries flagged throttleExempt, in the table's order", () => {
  const flagged = EVENTS.filter((e) => e.throttleExempt).map((e) => e.kind);
  assert.ok(flagged.length > 0, "some kind is exempt");
  assert.deepEqual([...THROTTLE_EXEMPT_KINDS], flagged);
  for (const e of EVENTS) assert.equal(typeof e.throttleExempt, "boolean", e.kind);
});

test("every entry has a render and a githubTime, and toMessage and githubTime go through them", () => {
  for (const e of EVENTS) {
    assert.equal(typeof e.render, "function", `${e.kind}: render`);
    assert.equal(typeof e.githubTime, "function", `${e.kind}: githubTime`);
    const change: Change = { kind: e.kind, snapshot };
    const text = e.render(change, null);
    assert.ok(text.what.length > 0, `${e.kind}: what`);
    assert.ok(text.nextStep.length > 0, `${e.kind}: nextStep`);
    const message = toMessage(change);
    assert.ok(message.content.startsWith(`${text.what} ${text.nextStep}`.replace(/ {2,}/g, " ")), e.kind);
    assert.equal(message.meta.kind, e.kind);
    assert.equal(githubTime(change), e.githubTime(change), e.kind);
    // A change's own time comes before its kind's.
    assert.equal(githubTime({ ...change, at: "2030-01-02T03:04:05Z" }), "2030-01-02T03:04:05Z", e.kind);
  }
});
