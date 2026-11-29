// The launch checks' table (lib/checks/index.mjs): its order, and that the runner skips a check exactly when a check
// it needs is not ready, with that check's reason.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

import { CHECKS, runChecks } from "../../../lib/checks/index.mjs";

test("the checks are listed in the order the user is shown them, each id once", () => {
  assert.deepEqual(
    CHECKS.map((check) => check.id),
    [
      "gh_missing",
      "gh_signed_out",
      "token_env",
      "several_accounts",
      "git_missing",
      "not_a_repo",
      "no_github_remote",
      "no_workflows",
      "fork",
      "proxy",
      "tls_checks_off",
      "data_dir",
      "live_events",
      "windows",
    ],
  );
});

test("a check needs only checks listed before it, and each of those says why the ones after it are skipped", () => {
  const before = new Map();
  let needs = 0;
  for (const check of CHECKS) {
    for (const id of check.needs) {
      needs++;
      assert.ok(before.has(id), `${check.id} needs ${id}, which is not listed before it`);
      assert.ok(before.get(id).unmet, `${id} is needed by ${check.id} and gives no reason`);
    }
    before.set(check.id, check);
  }
  assert.ok(needs >= 8, `${needs} needs were read`);
});

const row = (id, state) => ({ id, label: id, state });
const table = (states) => [
  { id: "a", label: "A", needs: [], unmet: "a is not ready", run: (_facts, label) => row(label, states.a) },
  { id: "b", label: () => "B", needs: ["a"], unmet: (facts) => `b is not ready ${facts}`, run: () => states.b },
  { id: "c", label: "C", needs: ["a", "b"], run: () => row("c", "ready") },
];

test("the runner hands a check its label, and lists the rows in the table's order", () => {
  const rows = runChecks(table({ a: "ready", b: row("b", "ready") }), "here");
  assert.deepEqual(rows, [row("A", "ready"), row("b", "ready"), row("c", "ready")]);
});

test("a check is skipped for the first check it needs that is not ready, whatever state that one is in", () => {
  for (const state of ["not_ready", "unknown", "skipped"]) {
    const rows = runChecks(table({ a: state, b: row("b", "ready") }), "here");
    assert.deepEqual(rows.slice(1), [
      { id: "b", label: "B", state: "skipped", why: "a is not ready" },
      { id: "c", label: "C", state: "skipped", why: "a is not ready" },
    ]);
  }
  const rows = runChecks(table({ a: "ready", b: row("b", "unknown") }), "here");
  assert.deepEqual(rows[2], { id: "c", label: "C", state: "skipped", why: "b is not ready here" });
});

test("a check with no row is not listed, and what needs it is skipped", () => {
  const rows = runChecks(table({ a: "ready", b: null }), "here");
  assert.deepEqual(rows, [row("A", "ready"), { id: "c", label: "C", state: "skipped", why: "b is not ready here" }]);
});
