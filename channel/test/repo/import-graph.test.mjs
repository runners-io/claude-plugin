// Which module may import which. Read from the source with a pattern, not a parser: every import here is written on
// one statement with a literal path, and the test fails if it finds none.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SOURCE = /\.(mjs|ts|mts)$/;
const FOLDERS = ["lib", "hooks", "skills", "scripts", "channel/src"];

function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return SOURCE.test(name) ? [path] : [];
  });
}

/** Every relative path a file imports: `from "./x"`, `import "./x"` and `import("./x")`, type-only ones included. */
function imports(file) {
  const text = readFileSync(file, "utf8");
  const found = [...text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g)];
  return found.map((m) => resolve(dirname(file), m[1]));
}

const files = FOLDERS.flatMap((folder) => sources(join(root, folder)));
const graph = new Map(files.map((file) => [file, imports(file)]));
const name = (file) => relative(root, file).split("\\").join("/");
const folderOf = (file) => FOLDERS.find((folder) => name(file).startsWith(`${folder}/`));

test("the graph was read: every import names a file that exists", () => {
  const edges = [...graph.values()].flat();
  assert.ok(files.length > 40, `${files.length} source files`);
  assert.ok(edges.length > 100, `${edges.length} imports`);
  // A declaration file stands in for its module, so `x.mjs` may be imported where only `x.d.mts` is checked.
  for (const [file, targets] of graph)
    for (const target of targets)
      assert.ok(existsSync(target), `${name(file)} imports ${name(target)}, which is not there`);
});

test("no module imports itself through others: there is no cycle, type-only imports included", () => {
  const state = new Map();
  const cycles = [];
  const visit = (file, path) => {
    if (state.get(file) === "done") return;
    if (state.get(file) === "open") {
      cycles.push([...path.slice(path.indexOf(file)), file].map(name).join(" -> "));
      return;
    }
    state.set(file, "open");
    for (const target of graph.get(file) ?? []) visit(target, [...path, file]);
    state.set(file, "done");
  };
  for (const file of files) visit(file, []);
  assert.deepEqual(cycles, []);
});

test("lib/ imports nothing but lib/: not the channel, not a hook, not a skill", () => {
  let seen = 0;
  for (const [file, targets] of graph) {
    if (folderOf(file) !== "lib") continue;
    for (const target of targets) {
      seen++;
      assert.equal(folderOf(target), "lib", `${name(file)} imports ${name(target)}`);
    }
  }
  assert.ok(seen > 5, "lib's own imports were read");
});

test("the folders import one way: the hooks and the channel use lib, skills use lib, and nothing imports a hook", () => {
  const allowed = {
    lib: ["lib"],
    skills: ["skills", "lib"],
    // A hook is started, never imported: not even by another hook.
    hooks: ["skills", "lib"],
    scripts: ["scripts", "lib", "channel/src"],
    "channel/src": ["channel/src", "lib"],
  };
  let seen = 0;
  for (const [file, targets] of graph)
    for (const target of targets) {
      seen++;
      const from = folderOf(file);
      const to = folderOf(target);
      assert.ok(allowed[from].includes(to), `${name(file)} (${from}) imports ${name(target)} (${to})`);
    }
  assert.ok(seen > 100);
});

test("the tools do not depend on the loop: nothing under channel/src/tools imports the poller or a watcher", () => {
  const isTool = (file) => name(file).startsWith("channel/src/tools/");
  const isLoop = (file) =>
    name(file) === "channel/src/poller.ts" ||
    name(file).startsWith("channel/src/poller/") ||
    name(file).startsWith("channel/src/watchers/");
  let seen = 0;
  for (const [file, targets] of graph) {
    if (!isTool(file)) continue;
    for (const target of targets) {
      seen++;
      assert.ok(!isLoop(target), `${name(file)} imports ${name(target)}`);
    }
  }
  assert.ok(seen > 20, `${seen} imports under channel/src/tools were read`);
  assert.ok(files.some(isLoop), "the poller's own files were read");
});

test("hooks/ holds only what Claude Code or a person starts", () => {
  assert.deepEqual(readdirSync(join(root, "hooks")).sort(), [
    "hooks.json",
    "node.sh",
    "pr-created.mjs",
    "readiness.mjs",
    "session-start.mjs",
  ]);
});
