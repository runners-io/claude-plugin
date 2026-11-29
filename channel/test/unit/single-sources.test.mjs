// One answer per question. Each small rule has one home in lib/: where the plugin's folders are, what a repository's
// name may be, which remote is GitHub's, what a failed conclusion is. This file holds each rule to its inputs, and a
// row's comment says why its answer is the one kept.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FAILED_CONCLUSIONS, isFailedConclusion } from "../../../lib/conclusions.mjs";
import { errorMessage, MACHINE_ERROR_NAME, MachineError } from "../../../lib/errors.mjs";
import { isId, isRepoName, loginHost, PULL_URL, repoOfRemote } from "../../../lib/github-names.mjs";
import { INTERNAL_CODES } from "../../../lib/internal-codes.mjs";
import { obj, str, strOrNull } from "../../../lib/json.mjs";
import { cacheRoot, homeDir, stateRoot } from "../../../lib/paths.mjs";
import { ensureOwnFolder, isOwnFolder, requireOwnFolder, writeFileAtomic } from "../../../lib/private-fs.mjs";
import { loginHost as loginHostFromEnv } from "../../../lib/readiness/host.mjs";
import { run, runSync } from "../../../lib/run.mjs";
import { denied } from "../../../lib/telemetry/scrub.mjs";

const { parseGitHubRemote } = await import("../../src/git.ts");

/** The source of every module under `dir`, by its path from the plugin's root. */
function sources(dir) {
  const root = join(import.meta.dirname, "..", "..", "..");
  return readdirSync(join(root, dir), { recursive: true })
    .filter((name) => /\.(ts|mjs)$/.test(name))
    .map((name) => [`${dir}/${name}`, readFileSync(join(root, dir, name), "utf8")]);
}

/** Holds every module under `dir` that calls `name` to importing it from the lib module `home`. Answers how many do. */
function importedFrom(dir, name, home) {
  let users = 0;
  for (const [file, text] of sources(dir)) {
    assert.doesNotMatch(text, new RegExp(`(function|const|let|class) ${name}\\b`), `${file} has its own ${name}`);
    if (!new RegExp(`\\b${name}\\(`).test(text)) continue;
    assert.match(text, new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from "[./]*/lib/${home}";`), `${file} ${name}`);
    users++;
  }
  return users;
}
const { defaultScopeRoot } = await import("../../src/scopes.ts");
const { defaultSharedRoot } = await import("../../src/shared.ts");

const HOME = homedir();
const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "single-sources-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("the state folder is one rule, and scopes alone prefer the folder Claude Code gives the plugin", () => {
  const systemState = join(HOME, ".local", "state", "runners-io");
  const rows = [
    { env: { XDG_STATE_HOME: "/x/state", HOME: "/h" }, root: "/x/state/runners-io" },
    // The home is the handed environment's HOME, never the process's own.
    { env: { HOME: "/h" }, root: "/h/.local/state/runners-io" },
    { env: { XDG_STATE_HOME: "relative", HOME: "/h" }, root: "/h/.local/state/runners-io" },
    // Without an absolute HOME the system is asked. `systemHome: false` answers no folder at all instead: a caller
    // handed an environment of its own must not reach this user's real folder.
    { env: {}, root: systemState, fromEnvOnly: null },
    { env: { HOME: "relative" }, root: systemState, fromEnvOnly: null },
    {
      env: { CLAUDE_PLUGIN_DATA: "/data", XDG_STATE_HOME: "/x/state", HOME: "/h" },
      root: "/x/state/runners-io",
      scopes: "/data",
    },
    { env: { CLAUDE_PLUGIN_DATA: "relative", HOME: "/h" }, root: "/h/.local/state/runners-io" },
  ];
  for (const row of rows) {
    const label = JSON.stringify(row.env);
    assert.equal(stateRoot(row.env), row.root, label);
    const fromEnvOnly = "fromEnvOnly" in row ? row.fromEnvOnly : row.root;
    assert.equal(stateRoot(row.env, { systemHome: false }), fromEnvOnly, `from the environment only ${label}`);
    assert.equal(defaultScopeRoot(row.env), row.scopes ?? row.root, `scopes ${label}`);
  }
  assert.equal(homeDir({ HOME: "/h" }), "/h");
  assert.equal(homeDir({ HOME: "relative" }), HOME);
});

test("the cache folder is one rule: an absolute XDG_CACHE_HOME, else .cache under the home folder", () => {
  const rows = [
    { env: { XDG_CACHE_HOME: "/x/cache", HOME: "/h" }, root: "/x/cache/runners-io" },
    // The home is the environment's HOME, never the process's own.
    { env: { HOME: "/h" }, root: "/h/.cache/runners-io" },
    // A relative folder is not taken: it would be a folder under wherever the process happens to run.
    { env: { XDG_CACHE_HOME: "relative", HOME: "/h" }, root: "/h/.cache/runners-io" },
    // A relative HOME is not taken either: the system's home folder answers.
    { env: { HOME: "relative" }, root: join(HOME, ".cache", "runners-io") },
    { env: {}, root: join(HOME, ".cache", "runners-io") },
  ];
  for (const row of rows) {
    assert.equal(cacheRoot(row.env), row.root, JSON.stringify(row.env));
    assert.equal(defaultSharedRoot(row.env), row.root, `the shared store ${JSON.stringify(row.env)}`);
  }
});

test("a folder of this user's own: a real folder, not a symlink, not another user's", (t) => {
  const dir = scratch(t);
  const link = join(dir, "link");
  const file = join(dir, "file");
  symlinkSync(dir, link);
  writeFileSync(file, "");
  assert.equal(isOwnFolder(dir), true);
  assert.equal(isOwnFolder(HOME), true);
  assert.equal(isOwnFolder(link), false, "a symlink to a folder is not the folder");
  assert.equal(isOwnFolder(file), false);
  assert.throws(() => isOwnFolder(join(dir, "missing")), { code: "ENOENT" });
  if (process.getuid) assert.equal(isOwnFolder(dir, process.getuid() + 1), false, "another user's");
  assert.equal(isOwnFolder(dir, undefined), true, "where the platform has no users, the folder's shape decides");

  requireOwnFolder(dir);
  for (const [path, message] of [
    [link, `${link} is not a plain folder`],
    [file, `${file} is not a plain folder`],
  ])
    assert.throws(
      () => requireOwnFolder(path),
      (error) => error instanceof MachineError && error.message === message,
    );
  if (process.getuid)
    assert.throws(() => requireOwnFolder(dir, process.getuid() + 1), { message: `${dir} belongs to another user` });
});

test("ensureOwnFolder makes a 0700 folder, closes an open one, and refuses a symlink before touching it", (t) => {
  const dir = scratch(t);
  const made = join(dir, "made");
  ensureOwnFolder(made);
  assert.equal(statSync(made).mode & 0o777, 0o700);
  const open = join(dir, "open");
  ensureOwnFolder(open);
  writeFileSync(join(open, "kept"), "x");
  ensureOwnFolder(open);
  assert.equal(readFileSync(join(open, "kept"), "utf8"), "x", "an existing folder is kept");
  const target = join(dir, "target");
  ensureOwnFolder(target);
  const link = join(dir, "link");
  symlinkSync(target, link);
  assert.throws(() => ensureOwnFolder(link), MachineError);
  assert.throws(() => ensureOwnFolder(join(dir, "no", "parent")), { code: "ENOENT" });
});

test("writeFileAtomic writes a 0600 file whole, replaces a symlink without writing through it, and leaves no part", (t) => {
  const dir = scratch(t);
  const file = join(dir, "answer.json");
  writeFileAtomic(file, "one");
  assert.equal(readFileSync(file, "utf8"), "one");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  writeFileAtomic(file, "two");
  assert.equal(readFileSync(file, "utf8"), "two");
  const elsewhere = join(dir, "elsewhere");
  writeFileSync(elsewhere, "untouched");
  const linked = join(dir, "linked.json");
  symlinkSync(elsewhere, linked);
  writeFileAtomic(linked, "three");
  assert.equal(readFileSync(elsewhere, "utf8"), "untouched", "never written through the link");
  assert.equal(readFileSync(linked, "utf8"), "three");
  assert.deepEqual(
    readdirSync(dir).sort(),
    ["answer.json", "elsewhere", "linked.json"],
    "no part-written file is left",
  );
  assert.throws(() => writeFileAtomic(join(dir, "missing", "x.json"), "four"), { code: "ENOENT" });
});

test("a repository's name is one rule: GitHub's own, and never `.` or `..`", () => {
  const long = (n) => "a".repeat(n);
  const rows = [
    ["acme/widgets", true],
    ["Acme-1/wid.gets_2-x", true],
    ["a/b", true],
    [`${long(39)}/${long(100)}`, true],
    [`${long(40)}/x`, false],
    [`a/${long(101)}`, false],
    ["-acme/widgets", false],
    ["acme", false],
    ["acme/", false],
    ["/widgets", false],
    ["acme/wid/gets", false],
    ["acme/wid gets", false],
    ["acme/widgets\n", false],
    ["", false],
    // `.` and `..` are paths, not repository names.
    ["acme/.", false],
    ["acme/..", false],
    // A name may start with a dot: `.github` is a repository with pull requests of its own.
    ["acme/.github", true],
    ["acme/...", true],
    // An owner's name holds no `_` and no `.`, which a repository's name may.
    ["ac_me/widgets", false],
    ["ac.me/widgets", false],
  ];
  for (const [name, ok] of rows) assert.equal(isRepoName(name), ok, JSON.stringify(name));
  for (const notText of [null, undefined, 7, {}, ["acme/widgets"]]) assert.equal(isRepoName(notText), false);
});

test("a GitHub remote is read by one parser, wherever it is read", () => {
  const rows = [
    ["https://github.com/acme/widgets", "acme/widgets"],
    ["https://github.com/acme/widgets.git", "acme/widgets"],
    ["https://github.com/acme/widgets/", "acme/widgets"],
    ["https://github.com/acme/widgets.git/", "acme/widgets"],
    ["https://user@github.com/acme/widgets.git", "acme/widgets"],
    ["https://user:secret@github.com/acme/widgets.git", "acme/widgets"],
    ["git@github.com:acme/widgets.git", "acme/widgets"],
    ["git@github.com:acme/widgets", "acme/widgets"],
    ["ssh://git@github.com/acme/widgets.git", "acme/widgets"],
    ["ssh://git@github.com:22/acme/widgets", "acme/widgets"],
    ["  https://github.com/acme/widgets\n", "acme/widgets"],
    ["https://github.com/acme/.github", "acme/.github"],
    ["https://github.com/acme/widgets.git.git", "acme/widgets.git"],
    ["https://github.com/acme/.", null],
    ["https://github.com/acme/..", null],
    ["https://github.com/acme/..git", null],
    ["http://github.com/acme/widgets", null],
    ["https://github.com.evil.example/acme/widgets", null],
    ["https://evil.example/github.com/acme/widgets", null],
    ["https://gitlab.com/acme/widgets", null],
    ["https://github.example.com/acme/widgets", null],
    ["ssh://git@github.com:2222/acme/widgets", null],
    ["git@github.com:acme/wid/gets", null],
    ["https://github.com/acme", null],
    ["https://github.com/-acme/widgets", null],
    ["/home/me/widgets", null],
    ["", null],
  ];
  for (const [url, repo] of rows) {
    assert.equal(repoOfRemote(url), repo, JSON.stringify(url));
    assert.equal(parseGitHubRemote(url), repo, `the channel ${JSON.stringify(url)}`);
    if (repo) assert.equal(isRepoName(repo), true, `${repo} is a name the rest of the plugin takes`);
  }
  for (const notText of [null, undefined]) assert.equal(repoOfRemote(notText), null);
});

test("a pull request's address has one pattern", () => {
  const whole = new RegExp(`^${PULL_URL}/?$`);
  assert.deepEqual(whole.exec("https://github.com/acme/widgets/pull/12")?.slice(1), ["acme", "widgets", "12"]);
  assert.deepEqual(whole.exec("https://github.com/acme/.github/pull/7/")?.slice(1), ["acme", ".github", "7"]);
  for (const not of [
    "http://github.com/acme/widgets/pull/12",
    "https://github.com/acme/widgets/pulls/12",
    "https://github.com/acme/widgets/pull/1234567890",
    "https://github.com/-acme/widgets/pull/12",
    "https://gitlab.com/acme/widgets/pull/12",
  ])
    assert.equal(whole.test(not), false, not);
});

test("the host a login is read for: one rule for an address, and github.com where the setting is no address", () => {
  const rows = [
    ["https://api.github.com", "github.com"],
    ["https://api.github.com/", "github.com"],
    ["https://ghe.example.com/api/v3", "ghe.example.com"],
    ["https://ghe.example.com:8443/api/v3", "ghe.example.com:8443"],
    ["https://ghe.example.com:443/api/v3", "ghe.example.com"],
    ["http://127.0.0.1:4010", "127.0.0.1:4010"],
  ];
  for (const [api, host] of rows) {
    assert.equal(loginHost(api), host, api);
    assert.equal(loginHostFromEnv({ RUNNERS_IO_GITHUB_API: api }), host, `the setup checks ${api}`);
  }
  assert.ok(importedFrom("channel/src", "loginHost", "github-names.mjs") >= 1, "the channel reads the host by it");
  assert.throws(() => loginHost("not an address"));
  // The setup checks read the setting itself, which may be missing or wrong: they answer github.com and never throw.
  for (const env of [{}, { RUNNERS_IO_GITHUB_API: "" }, { RUNNERS_IO_GITHUB_API: "not an address" }])
    assert.equal(loginHostFromEnv(env), "github.com");
});

test("an id from GitHub is a safe positive integer", () => {
  const rows = [
    [1, true],
    [Number.MAX_SAFE_INTEGER, true],
    [0, false],
    [-1, false],
    [1.5, false],
    [Number.MAX_SAFE_INTEGER + 1, false],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
    ["1", false],
    [null, false],
    [undefined, false],
    [{}, false],
  ];
  for (const [value, ok] of rows) {
    assert.equal(isId(value), ok, String(value));
  }
  assert.ok(importedFrom("channel/src", "isId", "github-names.mjs") >= 2, "the channel checks an id by it");
});

test("a failed conclusion is one of three, and a cancelled one is not", () => {
  assert.deepEqual([...FAILED_CONCLUSIONS].sort(), ["failure", "startup_failure", "timed_out"]);
  assert.ok(Object.isFrozen(FAILED_CONCLUSIONS));
  for (const failed of FAILED_CONCLUSIONS) assert.equal(isFailedConclusion(failed), true, failed);
  for (const not of ["cancelled", "success", "neutral", "skipped", "action_required", "stale", "", null, undefined, 1])
    assert.equal(isFailedConclusion(not), false, String(not));
});

test("reading loose JSON: obj, str and strOrNull", () => {
  const object = { a: 1 };
  for (const value of [object, null, undefined, "text", "", 0, 7, true, [], [1], () => 1]) {
    assert.deepEqual(obj(value), value === object ? object : {}, `obj ${String(value)}`);
    const text = typeof value === "string";
    // For what is not text, `str` answers "" and `strOrNull` answers null: two answers, each under its own name.
    assert.equal(str(value), text ? value : "", `str ${String(value)}`);
    assert.equal(strOrNull(value), text ? value : null, `strOrNull ${String(value)}`);
  }
  assert.equal(obj(object), object, "the object itself, not a copy");
});

test("a MachineError is an Error by that name, and the telemetry refuses it by the same name", () => {
  const cause = new Error("inner");
  const error = new MachineError("the folder belongs to another user", { cause });
  assert.ok(error instanceof Error);
  assert.equal(error.name, MACHINE_ERROR_NAME);
  assert.equal(error.name, "MachineError");
  assert.equal(error.message, "the folder belongs to another user");
  assert.equal(error.cause, cause);
  assert.equal(denied(error), true, "never reported");
  assert.equal(denied(new TypeError("x is not a function")), false, "the control: a fault of the plugin's own is");
  assert.equal(errorMessage(error), "the folder belongs to another user");
  assert.equal(errorMessage("text"), "text");
  assert.equal(errorMessage(null, "nothing"), "nothing");
});

test("the codes a failed check may send are one list", () => {
  const sender = readFileSync(join(import.meta.dirname, "..", "..", "..", "lib", "telemetry", "sender.mjs"), "utf8");
  assert.match(sender, /import \{ INTERNAL_CODES \} from "\.\.\/internal-codes\.mjs";/, "the telemetry's list");
  for (const [file, text] of sources("lib/telemetry"))
    assert.doesNotMatch(text, /(const|let) INTERNAL_CODES\b/, `${file} has a copy of the list`);
  assert.ok(Object.isFrozen(INTERNAL_CODES));
  assert.ok(INTERNAL_CODES.includes("telemetry_self_test"));
  assert.equal(new Set(INTERNAL_CODES).size, INTERNAL_CODES.length);
});

test("one runner: what a program printed, its status, a missing program and a time limit", async () => {
  const node = process.execPath;
  const ok = await run(node, ["-e", "process.stdout.write('out')"], { timeoutMs: 10_000 });
  assert.deepEqual(ok, { ok: true, code: 0, errorCode: undefined, timedOut: false, stdout: "out" });
  const failed = await run(node, ["-e", "process.stdout.write('said'); process.exit(3)"], { timeoutMs: 10_000 });
  assert.deepEqual(failed, { ok: false, code: 3, errorCode: undefined, timedOut: false, stdout: "said" });
  const missing = await run(join(tmpdir(), "no-such-program-for-single-sources"), [], { timeoutMs: 10_000 });
  assert.deepEqual(missing, { ok: false, code: null, errorCode: "ENOENT", timedOut: false, stdout: "" });
  const slow = await run(node, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 200 });
  assert.equal(slow.ok, false);
  assert.equal(slow.timedOut, true);
  assert.equal(slow.code, null);
  const env = await run(node, ["-e", "process.stdout.write(process.env.SINGLE_SOURCES ?? 'unset')"], {
    timeoutMs: 10_000,
    env: { SINGLE_SOURCES: "given" },
  });
  assert.equal(env.stdout, "given");

  assert.equal(runSync(node, ["-e", "process.stdout.write('sync')"], { timeoutMs: 10_000 }), "sync");
  assert.throws(() => runSync(node, ["-e", "process.exit(2)"], { timeoutMs: 10_000 }));
});
