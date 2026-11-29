// The privacy boundary (lib/telemetry/scrub.mjs) on its own: what is never reported, and what a failure is cut down to
// before anything is built from it. Nothing here sends: every case reads what the module answers.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { MACHINE_ERROR_NAME } from "../../../lib/errors.mjs";
import {
  denied,
  deniedCode,
  deniedName,
  EXTERNAL,
  errorName,
  fingerprintOf,
  frameLines,
  MAX_FRAMES,
  PLUGIN_ROOT,
} from "../../../lib/telemetry/scrub.mjs";
import { brokenLookup, caught, deepFault, faults } from "../support/faulty.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SOURCE = readFileSync(join(ROOT, "lib", "telemetry", "scrub.mjs"), "utf8");
const FRAME =
  /^(<external>|[A-Za-z_$<][A-Za-z0-9_$.<>]{0,79} [a-z0-9][a-z0-9.-]{0,59}\.mjs:[1-9][0-9]{0,6}:[1-9][0-9]{0,5})$/;

/** The quoted entries of one of the module's lists, read from its source. */
function listed(name) {
  const body = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`).exec(SOURCE)?.[1];
  assert.ok(body, `${name} was not found in scrub.mjs`);
  return [...body.matchAll(/^\s*"([^"]+)",$/gm)].map((m) => m[1]);
}

/** A failure as its source throws it, on a stack through the plugin's files: only the deny-list stops it. */
function failure(shape) {
  const error = caught(() => brokenLookup());
  if (shape.name) error.name = shape.name;
  if (shape.message !== undefined) error.message = shape.message;
  for (const [k, v] of Object.entries(shape.props ?? {})) error[k] = v;
  return error;
}
const code = (c, more = {}) => ({ props: { code: c, ...more } });
const fetchFailed = (c) => ({
  name: "TypeError",
  message: "fetch failed",
  props: { cause: Object.assign(new Error("connect failed"), { code: c }) },
});

// ---- what is never reported -----------------------------------------------------------------------------------------

test("every name on the deny-list is denied, as the error's own name and as its cause's", () => {
  const names = [...listed("DENIED_NAMES"), MACHINE_ERROR_NAME];
  assert.ok(names.length >= 18, `${names.length} names were read`);
  assert.ok(names.includes("AbortError") && names.includes("ConfigError") && names.includes("MachineError"));
  for (const name of names) {
    assert.equal(deniedName(name), true, name);
    assert.equal(denied(failure({ name })), true, name);
    assert.equal(
      denied(
        Object.assign(
          caught(() => brokenLookup()),
          { cause: failure({ name }) },
        ),
      ),
      true,
      name,
    );
    assert.equal(denied(new AggregateError([failure({ name })], "several")), true, name);
  }
});

test("every code on the deny-list is denied, in lower and upper case", () => {
  const codes = listed("DENIED_CODES");
  assert.ok(codes.length >= 31, `${codes.length} codes were read`);
  assert.ok(codes.includes("auth") && codes.includes("enoent") && codes.includes("eio"));
  for (const c of codes) {
    for (const written of [c, c.toUpperCase()]) {
      assert.equal(deniedCode(written), true, written);
      assert.equal(denied(failure(code(written))), true, written);
    }
  }
});

test("the families of codes are denied: an HTTP status, Node's transport errors, certificates, notices, any errno", () => {
  for (const c of [
    "http_500",
    "HTTP_404",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "ERR_SSL_WRONG_VERSION_NUMBER",
    "ERR_SOCKET_CLOSED",
    "ERR_HTTP2_STREAM_ERROR",
    "ERR_PROXY_TUNNEL",
    "ERR_STREAM_PREMATURE_CLOSE",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_SOCKET",
    "CERT_HAS_EXPIRED",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "channel_inactive",
    "channel_throttled",
    "problem",
    "problem_details",
    "ENOTEMPTY",
    "EXDEV",
  ]) {
    assert.equal(deniedCode(c), true, c);
    assert.equal(denied(failure(code(c))), true, c);
  }
});

const NOT_REPORTED = {
  "GitHub 401": { name: "HttpError", props: { status: 401 } },
  "GitHub 403": { props: { status: 403 } },
  "GitHub 422": { props: { statusCode: 422 } },
  "GitHub 503": { name: "RequestError", props: { status: 503 } },
  "GitHub rate limit": { props: { status: 403, code: "rate_limited" } },
  "GitHub GraphQL": { name: "GraphqlResponseError" },
  DNS: fetchFailed("ENOTFOUND"),
  "connection refused": fetchFailed("ECONNREFUSED"),
  "fetch failed with no reason": { name: "TypeError", message: "fetch failed" },
  "undici socket": { name: "SocketError", props: { code: "UND_ERR_SOCKET" } },
  aborted: { name: "AbortError" },
  "TLS: self-signed": fetchFailed("SELF_SIGNED_CERT_IN_CHAIN"),
  "proxy closed the socket": code("ECONNRESET", { syscall: "read", errno: -54 }),
  "gh is not installed": code("ENOENT", { syscall: "spawn gh", path: "gh", spawnargs: ["auth", "token"] }),
  "gh is not signed in (exit 1)": { props: { code: 1, cmd: "gh auth token", killed: false, signal: null } },
  "a program was killed": { props: { killed: true, signal: "SIGTERM", cmd: "git status" } },
  "a syscall with no code": { props: { syscall: "open" } },
  "an errno with no code": { props: { errno: -2 } },
  "a full disk": code("ENOSPC", { syscall: "write", errno: -28 }),
  "an errno that is not listed": code("ENOTEMPTY"),
  "a setting the plugin refuses, a folder that is not the user's, a proxy that refuses": { name: "MachineError" },
};

for (const [what, shape] of Object.entries(NOT_REPORTED)) {
  test(`denied: ${what}`, () => {
    const error = failure(shape);
    assert.equal(denied(error), true);
    // Thrown again by the plugin's own code with this one as its cause, it is still not the plugin's fault.
    assert.equal(
      denied(
        Object.assign(
          caught(() => brokenLookup()),
          { cause: error },
        ),
      ),
      true,
    );
  });
}

test("a fault of the plugin's own is not denied, and neither is a value that is no error at all", () => {
  assert.equal(denied(caught(() => brokenLookup())), false);
  assert.equal(denied(caught(() => deepFault(5))), false);
  for (const f of faults) assert.equal(denied(caught(f)), false);
  // The plugin's own codes and names: the control for the lists above.
  for (const c of ["watch_cap_exceeded", "telemetry_self_test", "ERR_INVALID_ARG_TYPE", "", 7, null, undefined])
    assert.equal(deniedCode(c), false, String(c));
  for (const name of ["TypeError", "RangeError", "InternalError", "Error"]) assert.equal(deniedName(name), false, name);
  assert.equal(denied(failure(code("ERR_INVALID_ARG_TYPE"))), false);
  for (const value of [undefined, null, "a string was thrown", 42, true]) assert.equal(denied(value), false);
  // A chain of causes that comes back to itself ends.
  const a = caught(() => brokenLookup());
  const b = Object.assign(
    caught(() => brokenLookup()),
    { cause: a },
  );
  a.cause = b;
  assert.equal(denied(a), false);
});

// ---- the class name -------------------------------------------------------------------------------------------------

test("an error's name is its class name, and anything that is not shaped like one is Error", () => {
  assert.equal(errorName(new TypeError("x")), "TypeError");
  assert.equal(errorName(Object.assign(new Error("x"), { name: "InternalError" })), "InternalError");
  class PlantedSecretError extends Error {}
  // A name that is not shaped like one falls back to the class the plugin's code made the error with.
  assert.equal(errorName(Object.assign(new PlantedSecretError("x"), { name: "not a name" })), "PlantedSecretError");
  for (const name of [
    "/Users/planted-user/secret",
    "planted owner/repo",
    "gho_PLANTEDtoken0123456789abcdef!",
    "lowercase",
    "With Space",
    `A${"a".repeat(64)}`,
    "",
    7,
    null,
  ]) {
    const error = Object.assign(new Error("x"), { name });
    assert.equal(errorName(error), "Error", String(name));
  }
  // No constructor to fall back to, and values that are not objects.
  assert.equal(errorName(Object.assign(Object.create(null), { name: "has space" })), "Error");
  for (const value of [undefined, null, "TypeError", 42]) assert.equal(errorName(value), "Error");
});

// ---- the frames -----------------------------------------------------------------------------------------------------

test("a frame keeps a base name only, and only for a file of the plugin's own; everything else is <external>", () => {
  const error = new TypeError("x");
  error.stack = [
    "TypeError: x",
    `    at holdScope (file://${ROOT}/channel/dist/runners-io-channel.mjs:2213:19)`,
    `    at async Poller.tick [as run] (${ROOT}${sep}lib${sep}telemetry${sep}sender.mjs:10:3)`,
    `    at new Thing (${ROOT}${sep}hooks${sep}session-start.mjs:4:1)`,
    `    at ${ROOT}${sep}hooks${sep}pr-created.mjs:7:2`,
    "    at parse (node:internal/deps/undici/undici:1:1)",
    "    at /opt/elsewhere/lib/index.mjs:10:3",
    `    at dep (${ROOT}${sep}channel${sep}node_modules${sep}dep${sep}index.mjs:1:1)`,
    `    at typed (${ROOT}${sep}channel${sep}src${sep}main.ts:1:1)`,
    `    at upper (${ROOT}${sep}lib${sep}Upper.mjs:1:1)`,
    "    at f (file:///tmp/other/lib/telemetry.mjs:1:1)",
    `    at last (${ROOT}${sep}lib${sep}proxy.mjs:9:9)`,
  ].join("\n");
  assert.deepEqual(frameLines(error, ROOT), [
    "holdScope runners-io-channel.mjs:2213:19",
    "Poller.tick sender.mjs:10:3",
    "Thing session-start.mjs:4:1",
    "<anonymous> pr-created.mjs:7:2",
    EXTERNAL,
    "last proxy.mjs:9:9",
  ]);
  assert.equal(EXTERNAL, "<external>");
});

test("with no folder of the plugin's to compare with, every line is <external>, and a value with no stack has no frames", () => {
  const error = caught(() => brokenLookup());
  assert.deepEqual(frameLines(error, null), [EXTERNAL]);
  assert.deepEqual(frameLines(error, ""), [EXTERNAL]);
  for (const value of [undefined, null, "a string was thrown", 42, {}, { stack: 7 }])
    assert.deepEqual(frameLines(value, ROOT), []);
  // The control: with the plugin's folder the same error names its own line.
  assert.match(frameLines(error, ROOT)[0], /^brokenLookup faulty\.mjs:\d+:\d+$/);
  assert.ok(frameLines(error, ROOT).includes(EXTERNAL), "the test runner's own lines are not named");
});

test("a real stack through the plugin's own code names the new modules by base name, and nothing longer", () => {
  // A fault thrown inside the module itself: a `root` whose conversion to text throws while a frame is being made.
  const inside = caught(() =>
    frameLines(
      caught(() => brokenLookup()),
      {
        toString() {
          throw new TypeError("thrown inside scrub.mjs");
        },
      },
    ),
  );
  const frames = frameLines(inside, ROOT);
  assert.match(frames[1], /^frameOf scrub\.mjs:\d+:\d+$/, frames.join(" | "));
  assert.match(frames[2], /^frameLines scrub\.mjs:\d+:\d+$/, frames.join(" | "));
  for (const f of frames) assert.match(f, FRAME);
});

test(`a deep stack is cut to ${MAX_FRAMES} lines, and a run of lines outside the plugin is written once`, () => {
  assert.equal(MAX_FRAMES, 8);
  const deep = frameLines(
    caught(() => deepFault(40)),
    ROOT,
  );
  assert.equal(deep.length, MAX_FRAMES);
  for (const f of deep) assert.match(f, /^deepFault faulty\.mjs:\d+:\d+$/);
  const outside = new Error("x");
  outside.stack = `Error: x\n${Array.from({ length: 30 }, (_, i) => `    at f${i} (/opt/elsewhere/a${i}.mjs:1:1)`).join("\n")}`;
  assert.deepEqual(frameLines(outside, ROOT), [EXTERNAL]);
  const mixed = new Error("x");
  mixed.stack = `Error: x\n${Array.from(
    { length: 30 },
    (_, i) => `    at f${i} (${i % 2 ? "/opt/elsewhere" : `${ROOT}${sep}lib`}${sep}a.mjs:${i + 1}:1)`,
  ).join("\n")}`;
  const cut = frameLines(mixed, ROOT);
  assert.equal(cut.length, MAX_FRAMES);
  assert.deepEqual(cut.slice(0, 3), ["f0 a.mjs:1:1", EXTERNAL, "f2 a.mjs:3:1"]);
});

test("a line of the message that looks like a stack line is not sent as one", () => {
  const error = caught(() => brokenLookup(`\n    at plantedRepoName (file://${ROOT}/hooks/planted.mjs:1:1)`));
  const frames = frameLines(error, ROOT);
  assert.equal(
    frames.some((f) => f.includes("planted")),
    false,
    frames.join(" | "),
  );
  assert.match(frames[0], /^brokenLookup faulty\.mjs:/);
});

// ---- nothing private survives ---------------------------------------------------------------------------------------

test("no path separator, home folder, user name, message text or environment value survives in the frames, the name or the fingerprint", () => {
  const planted = {
    token: "gho_PLANTEDtoken0123456789abcdef",
    repo: "planted-owner/planted-secret-repo",
    branch: "planted/feature-branch-name",
    path: "/Users/planted-user/work/planted-project/src/app.ts",
    login: "planted-github-login",
    envValue: "planted-env-value-9f3c",
  };
  process.env.PLANTED_SECRET = planted.envValue;
  process.env.GH_TOKEN_PLANTED = planted.token;
  try {
    const real = caught(() => brokenLookup(Object.values(planted).join(" ")));
    real.path = planted.path;
    real.repo = planted.repo;
    // A stack whose every part carries something planted: the function, the folder, the file, a second message line.
    const made = new TypeError(`${planted.token}\n    at leak (${ROOT}${sep}lib${sep}planted-message-line.mjs:1:1)`);
    made.name = planted.repo;
    made.stack = [
      `${planted.repo}: ${made.message}`,
      `    at ${planted.login} (${ROOT}${sep}lib${sep}proxy.mjs:3:4)`,
      `    at planted owner/repo (${ROOT}${sep}lib${sep}proxy.mjs:5:6)`,
      `    at run (${homedir()}${sep}planted-project${sep}src${sep}app.mjs:1:1)`,
      `    at run (${ROOT}${sep}lib${sep}${planted.envValue}${sep}proxy.mjs:7:8)`,
      `    at run (${ROOT}${sep}lib${sep}Planted Secret Repo.mjs:1:1)`,
      `    at run (${ROOT}${sep}lib${sep}proxy.mjs:${planted.token}:1)`,
      `    at run (file://${ROOT}/lib/%E0%A4%A.mjs:1:1)`,
    ].join("\n");
    let read = 0;
    for (const error of [real, made]) {
      const frames = frameLines(error, ROOT);
      const name = errorName(error);
      const fingerprint = fingerprintOf(name, frames, null);
      assert.ok(frames.length >= 1, "the control: the stack was read");
      assert.ok(
        frames.some((f) => f !== EXTERNAL),
        "the control: a line of the plugin's own was let through",
      );
      for (const f of frames) assert.match(f, FRAME);
      assert.match(name, /^[A-Z][A-Za-z0-9]{0,63}$/);
      assert.match(fingerprint, /^[0-9a-f]{16}$/);
      const out = [...frames, name, fingerprint].join("\n");
      for (const [what, value] of Object.entries(planted))
        assert.equal(out.includes(value), false, `the ${what} is in what came out: ${out}`);
      for (const word of ["planted", "Planted", "Cannot read", "/", "\\", "gho_"])
        assert.equal(out.includes(word), false, `"${word}" is in what came out: ${out}`);
      for (const [what, value] of [
        ["home folder", homedir()],
        ["user name", userInfo().username],
        ["machine name", hostname()],
        ["working folder", process.cwd()],
        ["plugin folder", ROOT],
        ["temporary folder", tmpdir()],
      ]) {
        if (value.length >= 3) assert.equal(out.includes(value), false, `the ${what} (${value}) is in: ${out}`);
      }
      read++;
    }
    assert.equal(read, 2);
    // The made stack, line by line: the login passes as a function name only where it is shaped like one, and here
    // it is not (a hyphen), so the line keeps its place with no name.
    assert.deepEqual(frameLines(made, ROOT), [
      "<anonymous> proxy.mjs:3:4",
      "<anonymous> proxy.mjs:5:6",
      EXTERNAL,
      "run proxy.mjs:7:8",
      EXTERNAL,
    ]);
  } finally {
    delete process.env.PLANTED_SECRET;
    delete process.env.GH_TOKEN_PLANTED;
  }
});

// ---- the fingerprint ------------------------------------------------------------------------------------------------

test("the fingerprint is the same for the same name, frames and code, and differs when one of them does", () => {
  const frames = ["a x.mjs:1:1", EXTERNAL, "b y.mjs:2:2", "c z.mjs:3:3", "d w.mjs:4:4"];
  const print = fingerprintOf("TypeError", frames, "watch_cap_exceeded");
  assert.match(print, /^[0-9a-f]{16}$/);
  assert.equal(fingerprintOf("TypeError", [...frames], "watch_cap_exceeded"), print);
  assert.notEqual(fingerprintOf("RangeError", frames, "watch_cap_exceeded"), print);
  assert.notEqual(fingerprintOf("TypeError", frames, "scope_holdings_negative"), print);
  assert.notEqual(fingerprintOf("TypeError", frames, null), print);
  assert.equal(fingerprintOf("TypeError", frames), fingerprintOf("TypeError", frames, null), "no code is null");
  assert.notEqual(fingerprintOf("TypeError", ["a x.mjs:1:2", ...frames.slice(1)], "watch_cap_exceeded"), print);
  // The top 3 of the plugin's own frames only: one fault reached by two routes is one fault.
  assert.equal(fingerprintOf("TypeError", [...frames.slice(0, 4), "e v.mjs:5:5"], "watch_cap_exceeded"), print);
  assert.equal(
    fingerprintOf("TypeError", [EXTERNAL, ...frames.filter((f) => f !== EXTERNAL)], "watch_cap_exceeded"),
    print,
  );
  // A real fault, read twice.
  const one = () => caught(faults[0]);
  assert.equal(
    fingerprintOf(errorName(one()), frameLines(one(), ROOT)),
    fingerprintOf(errorName(one()), frameLines(one(), ROOT)),
  );
  assert.notEqual(
    fingerprintOf(errorName(one()), frameLines(one(), ROOT)),
    fingerprintOf("TypeError", frameLines(caught(faults[1]), ROOT)),
  );
});

// ---- the plugin's folder --------------------------------------------------------------------------------------------

test("the plugin's folder is worked out from where the module is: three levels above lib/telemetry/scrub.mjs", () => {
  assert.equal(PLUGIN_ROOT, ROOT);
  assert.equal(JSON.parse(readFileSync(join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8")).name, "runners-io");
  // The bundle is as deep: channel/dist/runners-io-channel.mjs is three levels below the same folder.
  assert.equal(dirname(dirname(dirname(join(ROOT, "channel", "dist", "runners-io-channel.mjs")))), ROOT);
  assert.equal(dirname(dirname(dirname(join(ROOT, "lib", "telemetry", "scrub.mjs")))), ROOT);
  assert.match(SOURCE, /return dirname\(dirname\(dirname\(fileURLToPath\(import\.meta\.url\)\)\)\);/);
});
