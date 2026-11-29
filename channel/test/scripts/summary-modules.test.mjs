// How the event-log summary is split (scripts/summary/): each module does nothing when imported, and the command
// line (scripts/event-log-summary.mjs) alone reads its arguments, prints and exits.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts");
const MODULES = readdirSync(join(SCRIPTS, "summary"))
  .filter((f) => f.endsWith(".mjs"))
  .sort();

function run(args, env = {}) {
  const clean = { ...process.env, ...env };
  delete clean.RUNNERS_IO_EVENT_LOG_DIR;
  return new Promise((done) => {
    execFile(
      process.execPath,
      [join(SCRIPTS, "event-log-summary.mjs"), ...args],
      { env: clean },
      (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr }),
    );
  });
}

test("the summary is split into the modules the command line names", () => {
  assert.deepEqual(MODULES, ["analyse.mjs", "github-audit.mjs", "read.mjs", "render.mjs", "shared.mjs"]);
});

test("importing a summary module prints nothing, exits nothing and reads no log", async () => {
  const written = [];
  const real = { out: process.stdout.write, err: process.stderr.write, exit: process.exit };
  const before = process.env.RUNNERS_IO_EVENT_LOG_DIR;
  // A directory that does not exist: a module that read the log on import would throw here.
  process.env.RUNNERS_IO_EVENT_LOG_DIR = join(SCRIPTS, "no-such-event-log");
  process.stdout.write = (chunk) => written.push(["stdout", String(chunk)]) > 0;
  process.stderr.write = (chunk) => written.push(["stderr", String(chunk)]) > 0;
  process.exit = (code) => {
    throw new Error(`a summary module called process.exit(${code}) on import`);
  };
  const exported = {};
  try {
    for (const f of MODULES) exported[f] = Object.keys(await import(pathToFileURL(join(SCRIPTS, "summary", f)).href));
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
    process.exit = real.exit;
    if (before === undefined) delete process.env.RUNNERS_IO_EVENT_LOG_DIR;
    else process.env.RUNNERS_IO_EVENT_LOG_DIR = before;
  }
  assert.deepEqual(written, []);
  for (const f of MODULES) assert.ok(exported[f].length > 0, `${f} exports nothing`);
});

test("no summary module reads the command line, prints or exits: only the command line does", () => {
  for (const f of MODULES) {
    const source = readFileSync(join(SCRIPTS, "summary", f), "utf8");
    for (const word of ["process.argv", "process.exit", "process.stdout", "process.stderr", "process.env", "console."])
      assert.ok(!source.includes(word), `scripts/summary/${f} uses ${word}`);
  }
  const cli = readFileSync(join(SCRIPTS, "event-log-summary.mjs"), "utf8");
  for (const word of ["process.argv", "process.exit", "process.stdout", "process.env"])
    assert.ok(cli.includes(word), `the command line does not use ${word}`);
});

test("every export of a summary module has a doc comment on the line above it", () => {
  let seen = 0;
  for (const f of MODULES) {
    const lines = readFileSync(join(SCRIPTS, "summary", f), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (!line.startsWith("export ")) return;
      seen++;
      assert.match(lines[i - 1] ?? "", /^(\/\*\*.*\*\/| \*\/)$/, `scripts/summary/${f}:${i + 1} has no doc comment`);
    });
  }
  assert.ok(seen >= 10, `only ${seen} exports were looked at`);
});

test("the command line says what it cannot evaluate, on both streams, and exits 2", async () => {
  const none = await run([]);
  assert.equal(none.code, 2);
  assert.equal(none.stdout, "could not evaluate: pass --dir, or set RUNNERS_IO_EVENT_LOG_DIR\n");
  assert.equal(none.stderr, none.stdout);

  // --dir with no value is the same as no --dir, and an unknown argument is ignored.
  const bare = await run(["--no-such-argument", "--dir"]);
  assert.equal(bare.code, 2);
  assert.equal(bare.stdout, "could not evaluate: pass --dir, or set RUNNERS_IO_EVENT_LOG_DIR\n");

  const since = await run(["--dir", SCRIPTS, "--since", "yesterday"]);
  assert.equal(since.code, 2);
  assert.equal(since.stdout, "could not evaluate: --since yesterday is neither like 24h nor a time\n");
  assert.equal(since.stderr, since.stdout);

  const api = await run(["--dir", SCRIPTS, "--github-api", "https://example.com/"]);
  assert.equal(api.code, 2);
  assert.equal(
    api.stdout,
    "could not evaluate: --github-api accepts only https://api.github.com, so your github.com login goes nowhere else: https://example.com\n",
  );
});
