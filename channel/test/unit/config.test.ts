// The channel's settings (src/config.ts): each one's default, the range it is held to, and what is refused. The token
// address's refusals as a user meets them are in secrets.test.ts.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MachineError } from "../../../lib/errors.mjs";
import { apiHost, checkTokenUrl, fakeGitHubAllowed, isLoopback, loadConfig } from "../../src/config.ts";

const TESTS = { RUNNERS_IO_TEST_FAKE_GITHUB: "1" };

test("githubApi: api.github.com when unset or empty, and a setting's trailing slashes are dropped", () => {
  assert.equal(loadConfig({}).githubApi, "https://api.github.com");
  assert.equal(loadConfig({ RUNNERS_IO_GITHUB_API: "" }).githubApi, "https://api.github.com");
  assert.equal(
    loadConfig({ RUNNERS_IO_GITHUB_API: "https://github.example.com/api/v3//" }).githubApi,
    "https://github.example.com/api/v3",
  );
  assert.equal(checkTokenUrl("http://localhost:8790/", "x", TESTS), "http://localhost:8790");
});

test("githubApi refusals are MachineErrors that name the setting: no URL, no https, a login in it, this machine", () => {
  const refused: [string, Record<string, string>, RegExp][] = [
    ["not an address", {}, /^THE_SETTING is not a URL$/],
    ["http://github.example.com", {}, /^THE_SETTING must be https \(it names github\.example\.com over http\)$/],
    ["ftp://github.example.com", {}, /^THE_SETTING must be https \(it names github\.example\.com over ftp\)$/],
    ["https://someone@github.example.com", {}, /^THE_SETTING must not hold a user name or a password/],
    ["https://127.0.0.1:8443", {}, /^THE_SETTING may name this machine only in the plugin's own tests/],
    ["ftp://127.0.0.1", TESTS, /^THE_SETTING may name this machine only in the plugin's own tests/],
  ];
  for (const [address, env, message] of refused) {
    assert.throws(
      () => checkTokenUrl(address, "THE_SETTING", env),
      (error: unknown) => error instanceof MachineError && message.test(error.message),
      address,
    );
  }
  assert.throws(() => loadConfig({ RUNNERS_IO_GITHUB_API: "not an address" }), /^MachineError: RUNNERS_IO_GITHUB_API/);
});

test("projectDir: CLAUDE_PROJECT_DIR, else the folder the process runs in", () => {
  assert.equal(loadConfig({ CLAUDE_PROJECT_DIR: "/work/repo" }).projectDir, "/work/repo");
  assert.equal(loadConfig({}).projectDir, process.cwd());
  assert.equal(loadConfig({ CLAUDE_PROJECT_DIR: "" }).projectDir, process.cwd());
});

test("autoSubscribe: pr unless the setting is the word off, in any case and with spaces around it", () => {
  for (const off of ["off", "OFF", " Off "])
    assert.equal(loadConfig({ RUNNERS_IO_AUTO_SUBSCRIBE: off }).autoSubscribe, "off");
  for (const pr of [undefined, "", "pr", "on", "no", "false", "0"])
    assert.equal(loadConfig({ RUNNERS_IO_AUTO_SUBSCRIBE: pr }).autoSubscribe, "pr", String(pr));
});

test("pollSeconds: 20 when unset or not a number, else whole seconds held to 5 at least and 300 at most", () => {
  const poll = (value?: string) => loadConfig({ RUNNERS_IO_POLL_SECONDS: value }).pollSeconds;
  assert.equal(poll(), 20);
  for (const unreadable of ["soon", "20s", "Infinity", "${user_config.poll_seconds}"])
    assert.equal(poll(unreadable), 20);
  assert.equal(poll("5"), 5);
  assert.equal(poll("300"), 300);
  assert.equal(poll("45"), 45);
  assert.equal(poll("7.9"), 7, "a fraction is cut, not rounded");
  for (const low of ["4", "0", "-60"]) assert.equal(poll(low), 5, low);
  for (const high of ["301", "86400"]) assert.equal(poll(high), 300, high);
});

test("eventLogDir: none unless the setting is an absolute path, which is kept as it is written", () => {
  const dir = (value?: string) => loadConfig({ RUNNERS_IO_EVENT_LOG_DIR: value }).eventLogDir;
  for (const none of [undefined, "", "logs", "./logs", "~/logs"]) assert.equal(dir(none), null, String(none));
  assert.equal(dir("/var/log/runners-io/"), "/var/log/runners-io/");
});

test("rateFloor: 200 when unset, empty or not a number, else a whole number held to 0 at least and 5000 at most", () => {
  const floor = (value?: string) => loadConfig({ RUNNERS_IO_RATE_FLOOR: value }).rateFloor;
  for (const unreadable of [undefined, "", "   ", "many", "${user_config.rate_floor}"])
    assert.equal(floor(unreadable), 200, String(unreadable));
  assert.equal(floor("0"), 0);
  assert.equal(floor("5000"), 5000);
  assert.equal(floor("999.9"), 999);
  assert.equal(floor("-1"), 0);
  assert.equal(floor("5001"), 5000);
});

test("reviewRequests: on only for the word on, in any case and with spaces around it", () => {
  for (const on of ["on", "ON", " On "])
    assert.equal(loadConfig({ RUNNERS_IO_REVIEW_REQUESTS: on }).reviewRequests, true);
  for (const off of [undefined, "", "off", "true", "1", "yes"])
    assert.equal(loadConfig({ RUNNERS_IO_REVIEW_REQUESTS: off }).reviewRequests, false, String(off));
});

test("isLoopback knows this machine's names, and fakeGitHubAllowed is the tests' switch set to 1 and nothing else", () => {
  for (const local of ["127.0.0.1", "localhost", "[::1]", "::1"]) assert.equal(isLoopback(local), true, local);
  for (const other of ["", "api.github.com", "localhost.example.com", "10.0.0.5"])
    assert.equal(isLoopback(other), false, other);
  assert.equal(fakeGitHubAllowed(TESTS), true);
  for (const value of [undefined, "", "0", "true", "yes"])
    assert.equal(fakeGitHubAllowed({ RUNNERS_IO_TEST_FAKE_GITHUB: value }), false, String(value));
});

test("apiHost answers a host and port for any address, and a fixed phrase for one it cannot read", () => {
  assert.equal(apiHost("https://api.github.com"), "api.github.com");
  assert.equal(
    apiHost("https://someone:made-up-word@github.example.com:8443/api/v3?key=made-up"),
    "github.example.com:8443",
  );
  assert.equal(apiHost("not an address"), "an address that cannot be read");
});
