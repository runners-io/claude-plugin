// How the telemetry is split (lib/telemetry/): every name is exported by exactly one of the four modules, and the
// privacy boundary imports nothing that could hand it the environment.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as codes from "../../../lib/internal-codes.mjs";
import * as policy from "../../../lib/telemetry/policy.mjs";
import * as report from "../../../lib/telemetry/report.mjs";
import * as scrub from "../../../lib/telemetry/scrub.mjs";
import * as sender from "../../../lib/telemetry/sender.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (...parts) => readFileSync(join(ROOT, ...parts), "utf8");

/** Every module a source file imports, as written. */
function imported(text) {
  const found = text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g);
  return [...new Set([...found].map((m) => m[1]))].sort();
}

/** Every name the telemetry offers its callers. */
const NAMES = [
  "GONE_FOR_MS",
  "INTERNAL_CODES",
  "MAX_BODY_BYTES",
  "MAX_FRAMES",
  "MAX_REPORTS_PER_DAY",
  "PLUGIN_ROOT",
  "SEND_TIMEOUT_MS",
  "SETTING_ENV",
  "TELEMETRY_URL",
  "TEST_URL_ENV",
  "createTelemetry",
  "denied",
  "errorReport",
  "fingerprintOf",
  "frameLines",
  "installPing",
  "manifestVersion",
  "needsTunnel",
  "runHook",
  "telemetryEndpoint",
  "telemetryLine",
  "telemetrySwitch",
];

test("every name the telemetry offers is exported by exactly one module, and no other module exports it", () => {
  const homes = { codes, policy, report, scrub, sender };
  let seen = 0;
  for (const name of NAMES) {
    const home = Object.entries(homes).filter(([, module]) => name in module);
    assert.equal(home.length, 1, `${name} is exported by ${home.map(([n]) => n).join(", ") || "no module"}`);
    assert.equal(home[0][0] === "codes", name === "INTERNAL_CODES", `${name} is in ${home[0][0]}`);
    seen++;
  }
  assert.equal(seen, 22);
  // The values the README, the legal page's test and scripts/check-plugin.mjs read.
  assert.equal(policy.TELEMETRY_URL, "https://www.runners.io/api/plugin/telemetry");
  assert.equal(report.MAX_BODY_BYTES, 1024);
  assert.equal(scrub.MAX_FRAMES, 8);
  assert.equal(policy.MAX_REPORTS_PER_DAY, 5);
  assert.equal(policy.SEND_TIMEOUT_MS, 2000);
  assert.equal(policy.GONE_FOR_MS, 7 * 24 * 60 * 60_000);
  assert.equal(policy.TEST_URL_ENV, "RUNNERS_IO_TEST_TELEMETRY_URL");
  assert.equal(policy.SETTING_ENV, "CLAUDE_PLUGIN_OPTION_TELEMETRY");
});

test("lib/telemetry/ holds the four modules, and no file beside it forwards their names", () => {
  assert.deepEqual(readdirSync(join(ROOT, "lib", "telemetry")).sort(), [
    "policy.mjs",
    "report.mjs",
    "scrub.mjs",
    "sender.mjs",
  ]);
  assert.ok(existsSync(join(ROOT, "lib", "telemetry", "policy.mjs")), "the control: a module is found where it is");
  for (const gone of ["telemetry.mjs", "telemetry.d.mts"])
    assert.equal(existsSync(join(ROOT, "lib", gone)), false, `lib/${gone} is back`);
  // The one list of codes is read from its own module, never copied.
  assert.ok(imported(read("lib", "telemetry", "sender.mjs")).includes("../internal-codes.mjs"));
  // scripts/check-plugin.mjs looks for this text in the bundle, which holds it only while it is declared this way.
  assert.ok(
    read("lib", "telemetry", "policy.mjs").includes(
      'export const TELEMETRY_URL = "https://www.runners.io/api/plugin/telemetry";',
    ),
  );
});

test("the privacy boundary imports Node's own modules and lib/errors.mjs, and neither reads the environment", () => {
  const source = read("lib", "telemetry", "scrub.mjs");
  assert.deepEqual(imported(source), ["../errors.mjs", "node:crypto", "node:path", "node:url"]);
  // Not node:fs, node:os, node:child_process or node:net: it opens no file, asks the system nothing and sends nothing.
  for (const text of [source, read("lib", "errors.mjs")]) {
    assert.doesNotMatch(text, /process\.env|\benv\b|homedir|userInfo|hostname|process\.cwd|readFile|fetch\(/);
    assert.deepEqual(
      imported(text).filter((path) => !path.startsWith("node:") && path !== "../errors.mjs"),
      [],
    );
  }
  assert.ok(existsSync(join(ROOT, "lib", "errors.mjs")));
  // The control: the same reading finds the environment where it is read.
  assert.match(read("lib", "telemetry", "policy.mjs"), /process\.env/);
  assert.match(read("lib", "paths.mjs"), /homedir/);
});

test("the modules import one way: scrub, then report, then policy, then sender", () => {
  const own = (name) => imported(read("lib", "telemetry", name)).filter((path) => path.startsWith("./"));
  assert.deepEqual(own("scrub.mjs"), []);
  assert.deepEqual(own("report.mjs"), ["./scrub.mjs"]);
  assert.deepEqual(own("policy.mjs"), ["./report.mjs"]);
  assert.deepEqual(own("sender.mjs"), ["./policy.mjs", "./report.mjs", "./scrub.mjs"]);
});

test("the manifest's version is read from the folder the plugin's root is worked out to be", () => {
  const manifest = JSON.parse(read(".claude-plugin", "plugin.json"));
  assert.equal(sender.manifestVersion(), manifest.version);
  assert.equal(sender.manifestVersion(ROOT), manifest.version);
  assert.equal(sender.manifestVersion(null), null);
  assert.equal(sender.manifestVersion(join(ROOT, "lib")), null, "a folder with no manifest");
});
