// The tools as a table: one module per tool under src/tools/, each a definition and a handler, put together by
// src/tools/index.ts in the order TOOL_NAMES gives.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { GitHubClient } from "../../src/github/client.ts";
import { ScopeStore } from "../../src/scopes.ts";
import { Subscriptions } from "../../src/subscriptions.ts";
import { makeTools, TOOL_NAMES, TOOLS } from "../../src/tools/index.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "tools");
/** The modules that hold what the tools share, not a tool. */
const SHARED = ["args.ts", "context.ts", "index.ts", "schema.ts", "text.ts", "types.ts"];
/** A tool's module: its name with dashes for the underscores. */
const moduleOf = (name: string) => `${name.replaceAll("_", "-")}.ts`;

/** A host that reaches nothing: an unknown tool and the list need no GitHub. */
const host = (withScopes: boolean) =>
  makeTools({
    subs: new Subscriptions(),
    gh: {} as GitHubClient,
    readScope: async () => ({ repo: null, branch: null }),
    ...(withScopes ? { scopes: new ScopeStore(null) } : {}),
  });

test("src/tools/ holds the shared modules and one module per tool, and nothing else", () => {
  const found = readdirSync(folder).sort();
  assert.deepEqual(found, [...SHARED, ...TOOL_NAMES.map(moduleOf)].sort());
});

test("every tool's module exports a def and a handle, and its def carries the tool's own name", async () => {
  for (const name of TOOL_NAMES) {
    const module = await import(pathToFileURL(join(folder, moduleOf(name))).href);
    assert.equal(typeof module.def, "function", `${name}: def`);
    assert.equal(typeof module.handle, "function", `${name}: handle`);
    assert.equal(module.def(false).name, name);
    assert.equal(module.def(true).name, name);
  }
});

test("index.ts puts the six together in TOOL_NAMES' order, and the host lists them in it", () => {
  assert.equal(TOOL_NAMES.length, 6);
  assert.deepEqual(
    TOOLS.map((tool) => tool.def(false).name),
    [...TOOL_NAMES],
  );
  for (const withScopes of [false, true]) {
    assert.deepEqual(
      host(withScopes)
        .list()
        .map((d) => d.name),
      [...TOOL_NAMES],
    );
  }
});

test("every def is read-only and open-world, titled as the tool is, and takes no argument it does not name", () => {
  for (const withScopes of [false, true]) {
    const listed = host(withScopes).list();
    assert.equal(listed.length, TOOL_NAMES.length);
    for (const d of listed) {
      assert.deepEqual(d.annotations, { title: d.title, readOnlyHint: true, openWorldHint: true }, d.name);
      assert.ok(d.title.length > 0, d.name);
      assert.equal(d.inputSchema.type, "object", d.name);
      assert.equal(d.inputSchema.additionalProperties, false, d.name);
    }
  }
});

test("only subscribe and unsubscribe change with a scope store: they alone offer a scope", () => {
  const without = host(false).list();
  const withScopes = host(true).list();
  for (const [i, d] of withScopes.entries()) {
    const offers = "scope" in d.inputSchema.properties;
    assert.equal(offers, d.name === "subscribe" || d.name === "unsubscribe", d.name);
    assert.equal("scope" in without[i].inputSchema.properties, false, d.name);
  }
});

test("the host answers the same list every time it is asked", () => {
  const tools = host(false);
  assert.equal(tools.list(), tools.list());
});

test("an unknown tool is an error that names it, and no handler runs", async () => {
  const tools = host(false);
  assert.deepEqual(await tools.call("merge", {}), { text: "unknown tool: merge", isError: true });
  // A name every object has is not a tool either.
  assert.deepEqual(await tools.call("constructor", {}), { text: "unknown tool: constructor", isError: true });
  assert.deepEqual(await tools.call("", {}), { text: "unknown tool: ", isError: true });
});

test("control: a known tool is not answered as unknown", async () => {
  const r = await host(false).call("list_subscriptions", {});
  assert.deepEqual(r, { text: "No subscriptions in this session." });
});
