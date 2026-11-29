// The channel's log (src/log.ts): every line is redacted, goes to stderr only, and tests can silence it. The token
// shapes here are made up (../README.md).
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { log, redact, setQuiet } from "../../src/log.ts";

afterEach(() => setQuiet(false));

/** What `fn` writes to stderr and to stdout. */
function written(fn: () => void): { stderr: string[]; stdout: string[] } {
  const out = { stderr: [] as string[], stdout: [] as string[] };
  const real = { stderr: process.stderr.write, stdout: process.stdout.write };
  const keep = (lines: string[]) =>
    ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
  process.stderr.write = keep(out.stderr);
  process.stdout.write = keep(out.stdout);
  try {
    fn();
  } finally {
    process.stderr.write = real.stderr;
    process.stdout.write = real.stdout;
  }
  return out;
}

test("redact masks each GitHub token shape whole, and leaves the words around it", () => {
  const body = "Ab3dEf6hIj";
  for (const prefix of ["gho_", "ghp_", "ghu_", "ghs_", "ghr_"]) {
    assert.equal(redact(`sent ${prefix}${body} to GitHub`), "sent [redacted] to GitHub", prefix);
    assert.equal(redact(`(${prefix}${body}${body})`), "([redacted])", `${prefix}, a longer one`);
  }
  assert.equal(redact("github_pat_11ABCDEFG0_abcdefghijklmnop was refused"), "[redacted] was refused");
});

test("redact leaves alone what only starts like a token: too short, another letter, or inside a word", () => {
  for (const plain of [
    "gho_short",
    "ghx_Ab3dEf6hIj1234",
    "github_pat_tooShort",
    "xgho_Ab3dEf6hIj1234",
    "ghost_town_road",
  ])
    assert.equal(redact(plain), plain);
});

test("redact masks a bearer token up to the next space, quote or comma, whatever the header's case", () => {
  assert.equal(redact("Authorization: Bearer made-up.word_1 sent"), "Authorization: Bearer [redacted] sent");
  assert.equal(redact('{"authorization":"bearer made-up-word","x":1}'), '{"authorization":"bearer [redacted]","x":1}');
  assert.equal(redact("BEARER one, Bearer two"), "BEARER [redacted], Bearer [redacted]");
});

test("redact masks the value of a secret field in JSON, a form body or a query, and keeps the other fields", () => {
  assert.equal(
    redact('{"access_token":"made-up-1","scope":"repo","refresh_token": "made-up-2"}'),
    '{"access_token":"[redacted]","scope":"repo","refresh_token": "[redacted]"}',
  );
  assert.equal(
    redact("code=made-up-3&state=kept&code_verifier=made-up-4"),
    "code=[redacted]&state=kept&code_verifier=[redacted]",
  );
  assert.equal(redact("client_secret: made-up-5, retries: 2"), "client_secret: [redacted], retries: 2");
  assert.equal(redact("Token = made-up-6"), "Token = [redacted]");
});

test("redact returns text with nothing secret in it unchanged", () => {
  for (const plain of ["", "started 1.2.3; GitHub API host api.github.com", "acme/widgets#7 is at 3f2a9c1"])
    assert.equal(redact(plain), plain);
});

test("log writes one line to stderr, with the channel's name before it and the text redacted, and nothing to stdout", () => {
  const out = written(() => log("GitHub refused gho_Ab3dEf6hIj1234"));
  assert.deepEqual(out.stderr, ["[runners-io-channel] GitHub refused [redacted]\n"]);
  assert.deepEqual(out.stdout, [], "stdout is the MCP transport");
});

test("setQuiet(true) silences the log, and setQuiet(false) gives it back", () => {
  setQuiet(true);
  assert.deepEqual(written(() => log("not written")).stderr, []);
  setQuiet(false);
  assert.deepEqual(written(() => log("written")).stderr, ["[runners-io-channel] written\n"]);
});
