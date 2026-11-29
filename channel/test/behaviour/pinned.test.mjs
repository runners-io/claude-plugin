// What must not move when the code behind it is rearranged: the lists of event kinds, every event's text and
// attributes, the time GitHub gives each change, and the tools exactly as an MCP client is shown them. The expected
// values are files in test/support/pinned/, written by this file with UPDATE_PINNED=1 and read back on every run.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { REPOSITORY_ATTRIBUTES } = await import("../../src/events/meta.ts");
const { toMessage } = await import("../../src/format.ts");
const { githubTime, THROTTLE_EXEMPT_KINDS } = await import("../../src/poller/outbox.ts");
const { EVENT_KINDS } = await import("../../src/state.ts");
const { AUTO_QUIET_KINDS } = await import("../../src/subscriptions.ts");
const { makeTools, TOOL_NAMES } = await import("../../src/tools/index.ts");

const here = dirname(fileURLToPath(import.meta.url));
const file = (name) => join(here, "..", "support", "pinned", `${name}.json`);
const text = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** Holds `value` to the pinned file, or writes the file when UPDATE_PINNED=1. */
function pinned(name, value) {
  if (process.env.UPDATE_PINNED === "1") writeFileSync(file(name), text(value));
  assert.equal(text(value), readFileSync(file(name), "utf8"), `${name} differs from test/support/pinned/${name}.json`);
}

/** The kinds every copy of the plugin has. */
const kinds = [...EVENT_KINDS];
/** The tools' JSON, as text, with nothing in it that only some copies have. */
const toolsText = (list) => JSON.stringify(list);

const run = {
  id: 98765,
  name: "CI",
  status: "completed",
  conclusion: "failure",
  htmlUrl: "https://github.com/acme/widgets/actions/runs/98765",
  runAttempt: 2,
  event: "pull_request",
  triggeringActor: "octocat",
  startedAt: "2030-01-02T03:04:05Z",
  updatedAt: "2030-01-02T03:14:05Z",
};
const snapshot = {
  repo: "acme/widgets",
  pr: 123,
  state: "open",
  headSha: "0123456789abcdef0123456789abcdef01234567",
  headRef: "fix-login",
  baseRef: "main",
  mergeableState: "clean",
  prUrl: "https://github.com/acme/widgets/pull/123",
  author: "octocat",
  headRepo: "acme/widgets",
  updatedAt: "2030-01-02T03:20:00Z",
  closedAt: "2030-01-02T03:30:00Z",
  runs: [run, { ...run, id: 98766, name: "Lint", updatedAt: "2030-01-02T03:16:00Z" }],
};
/** One change carrying every optional field, so each kind renders whatever it reads. */
const full = {
  snapshot,
  run,
  approval: "deployment",
  failedJobs: ["lint", "test-unit"],
  conclusion: "failure",
  failedWorkflows: ["Lint", "Audit"],
  cancelledWorkflows: ["Deploy"],
  labelsAdded: ["ready", "hold"],
  labelsRemoved: ["wip"],
  prs: [123, 124],
  failing: ["CI", "Docs"],
  job: {
    id: 5,
    name: "test-unit",
    labels: ["ubuntu-latest"],
    url: "https://github.com/acme/widgets/actions/runs/98765/job/5",
    queuedSeconds: 400,
    annotations: [{ path: "src/a.ts", line: 12, level: "failure" }],
  },
  review: {
    login: "hubot",
    authorType: "member",
    path: "src/a.ts",
    line: 12,
    url: "https://github.com/acme/widgets/pull/123#discussion_r1",
    unresolved: 2,
    mergeState: "CLEAN",
    decision: "APPROVED",
  },
  workflows: 3,
};
/** The same change as each kind, seen by its author, by nobody known, and as a fork's or a stranger's pull request. */
const VARIANTS = {
  own: [full, "octocat"],
  "no viewer": [full, null],
  fork: [{ ...full, snapshot: { ...snapshot, headRepo: "stranger/widgets" } }, "octocat"],
  "another author": [{ ...full, snapshot: { ...snapshot, author: "somebody" } }, "octocat"],
  "maintainer approval, bare": [
    { snapshot: { ...snapshot, mergeableState: "dirty" }, run, approval: "maintainer", conclusion: "success" },
    "octocat",
  ],
  "nothing optional": [{ snapshot: { ...snapshot, runs: [] } }, undefined],
};

test("the lists of event kinds are what they were, in the same order", () => {
  pinned("event-lists", {
    kinds,
    autoQuiet: [...AUTO_QUIET_KINDS],
    throttleExempt: [...THROTTLE_EXEMPT_KINDS],
    repositoryAttributes: [...REPOSITORY_ATTRIBUTES],
  });
  assert.equal(new Set(EVENT_KINDS).size, EVENT_KINDS.length, "no kind twice");
});

test("every kind's message is what it was: the text, the attributes and GitHub's time for the change", () => {
  const messages = {};
  for (const kind of kinds) {
    messages[kind] = {};
    for (const [name, [change, viewer]] of Object.entries(VARIANTS)) {
      const message = toMessage({ ...change, kind }, viewer);
      messages[kind][name] = { ...message, githubTime: githubTime({ ...change, kind }) ?? null };
    }
  }
  assert.ok(Object.keys(messages).length >= 25, "the kinds were read");
  pinned("messages", messages);
});

test("the tools are listed to an MCP client exactly as they were", () => {
  const host = makeTools({ gh: {}, subs: {}, readScope: async () => ({}) });
  const list = host.list();
  assert.deepEqual(
    list.map((tool) => tool.name),
    [...TOOL_NAMES],
  );
  pinned("tools", JSON.parse(toolsText(list)));
});
