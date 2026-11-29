// The entry point (src/main.ts): its version, the `version` command and the telemetry setting a command line carries.
// Importing the module runs the command the process was started with, so this file sets that to `version` first.
// `status` and the server itself are run from the bundle (../bundle/doctor.test.mjs, ../bundle/bundle.test.mjs).
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SETTING_ENV } from "../../../lib/telemetry/policy.mjs";

/** Imports main.ts as `runners-io-channel version`, and answers the module with what it printed. */
async function importedAsVersion() {
  const argv = process.argv;
  const write = process.stdout.write;
  const printed: string[] = [];
  process.argv = [...argv.slice(0, 2), "version"];
  process.stdout.write = ((chunk: string | Uint8Array) => {
    printed.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    const module = await import("../../src/main.ts");
    // The command is answered in a promise the import does not wait for.
    await new Promise((resolve) => setImmediate(resolve));
    return { module, printed };
  } finally {
    process.stdout.write = write;
    process.argv = argv;
  }
}

const { module: main, printed } = await importedAsVersion();
const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

test("VERSION is the version the plugin's manifest and the channel's package give", () => {
  assert.match(main.VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(main.VERSION, json("../../../.claude-plugin/plugin.json").version);
  assert.equal(main.VERSION, json("../../package.json").version);
});

test("the version command prints the version on a line of its own, and nothing else", () => {
  assert.deepEqual(printed, [`${main.VERSION}\n`]);
});

test("takeTelemetrySetting applies on or off, in any case, and hands back the arguments without the flag and its word", () => {
  for (const [word, applied] of [
    ["on", "on"],
    ["off", "off"],
    ["OFF", "off"],
    [" On ", "on"],
  ]) {
    const env: Record<string, string | undefined> = {};
    assert.deepEqual(main.takeTelemetrySetting(["status", "--telemetry-setting", word], env), ["status"], word);
    assert.deepEqual(env, { [SETTING_ENV]: applied }, word);
  }
  const env: Record<string, string | undefined> = {};
  assert.deepEqual(main.takeTelemetrySetting(["--telemetry-setting", "off", "telemetry-test", "more"], env), [
    "telemetry-test",
    "more",
  ]);
  assert.equal(env[SETTING_ENV], "off");
});

test("takeTelemetrySetting changes no setting for any other word, such as a reference nothing replaced, and still drops it", () => {
  for (const word of ["${user_config.telemetry}", "true", "", "0"]) {
    const env: Record<string, string | undefined> = { [SETTING_ENV]: "on" };
    assert.deepEqual(main.takeTelemetrySetting(["status", "--telemetry-setting", word], env), ["status"], word);
    assert.deepEqual(env, { [SETTING_ENV]: "on" }, word);
  }
  const env: Record<string, string | undefined> = {};
  assert.deepEqual(main.takeTelemetrySetting(["status", "--telemetry-setting"], env), ["status"], "the flag came last");
  assert.deepEqual(env, {});
});

test("takeTelemetrySetting hands back arguments without the flag as they are, and sets nothing", () => {
  const env: Record<string, string | undefined> = {};
  const argv = ["status", "on"];
  assert.equal(main.takeTelemetrySetting(argv, env), argv);
  assert.equal(main.takeTelemetrySetting([], env).length, 0);
  assert.deepEqual(env, {});
});
