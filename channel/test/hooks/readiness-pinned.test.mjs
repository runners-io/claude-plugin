// What the setup checks answer must not move when the code behind them is rearranged: each fake machine's rows, the
// doctor's table, the launch notice and the files written. The expected values are test/support/pinned/readiness.json, written
// by this file with UPDATE_PINNED=1 and read back on every run. Anything long or repeated is kept once, under `parts`,
// and named by a hash of its content where it is used.
import "../support/isolated-home.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { liveEventsBlocker, managedChannels } from "../../../lib/checks/environment.mjs";
import { launchChecks } from "../../../lib/checks/index.mjs";
import { remoteHost } from "../../../lib/checks/repository.mjs";
import { stateRoot } from "../../../lib/paths.mjs";
import { clearFirstCall, firstCallRows, readFirstCall, recordFirstCall } from "../../../lib/readiness/first-call.mjs";
import { ghAccounts, ghConfigDir } from "../../../lib/readiness/gh-hosts.mjs";
import { loginHost, tokenVariable } from "../../../lib/readiness/host.mjs";
import { renderTable, setupNotice } from "../../../lib/readiness/render.mjs";
import { findings, mergeRows } from "../../../lib/readiness/rows.mjs";
import { setupFor } from "../../../lib/readiness/setup.mjs";
import { markSaid, readSetupState, recordDecline } from "../../../lib/readiness/setup-state.mjs";
import { ownerKey, projectKey } from "../../../lib/readiness/store.mjs";
import { fakeMachine, project } from "../support/fake-machine.mjs";
import { REAL_HOME, TEST_HOME } from "../support/isolated-home.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const PINNED = join(here, "..", "support", "pinned", "readiness.json");
const READINESS = join(here, "..", "..", "..", "hooks", "readiness.mjs");
const REAL_GIT = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

/** The plugin's folder as a launch is told it: fixed, so the decline command reads the same everywhere. */
const ROOT = "/Users/me/.claude/plugins/cache/runners-io/runners-io/0.3.14";
/** When GitHub's answers are recorded, and the clock every function is handed a few seconds later. */
const T0 = 1_800_000_000_000;
const NOW = T0 + 5000;
/** The project key the notice is asked with, where no real folder is behind it. */
const KEY = "0123456789abcdef";
/** The Node.js the proxy check is told it runs on, unless a case names another. */
const NODE = "20.19.0";

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** `value` with this machine's temporary paths and the project's key replaced by fixed words. */
function fixed(value, m, dir) {
  const swaps = [
    [realpathSync(m.root), "<MACHINE>"],
    [m.root, "<MACHINE>"],
    [projectKey(dir), "<PROJECT>"],
    [TEST_HOME, "<HOME>"],
    ...(REAL_HOME.length > 6 ? [[REAL_HOME, "<REAL_HOME>"]] : []),
  ];
  let text = JSON.stringify(value);
  for (const [from, to] of swaps) text = text.replaceAll(JSON.stringify(from).slice(1, -1), to);
  return JSON.parse(text);
}

/** A state file's content, or null when it is not there. */
function stateFile(m, name) {
  try {
    return JSON.parse(readFileSync(join(stateRoot(m.env), name), "utf8"));
  } catch {
    return null;
  }
}

/** A program on the machine's PATH that runs this shell text. */
function program(m, name, script) {
  writeFileSync(join(m.root, "bin", name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(m.root, "bin", name), 0o755);
}

/** A folder that is no repository, made without git. */
function bareFolder(m) {
  const dir = join(m.root, "project");
  mkdirSync(dir);
  return dir;
}

const managed = (m, name, value) =>
  writeFileSync(
    join(m.env.RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR, name),
    typeof value === "string" ? value : JSON.stringify(value),
  );
const record = (m, kind, more = {}) => recordFirstCall(m.env, kind, { now: T0, ...more });
const underAFile = (m, name) => {
  writeFileSync(join(m.root, "a-file"), "");
  m.env[name] = join(m.root, "a-file", "sub");
};

const ONE_ACCOUNT = "github.com:\n    users:\n        ada:\n    user: ada\n";
const TWO_ACCOUNTS =
  "github.com:\n    users:\n        ada:\n        ada-work:\n    git_protocol: https\n    user: ada-work\n";
const THREE_NO_ACTIVE = "github.com:\n    users:\n        ada:\n        bo:\n        cy:\n";
const CORP_HOSTS = "git.corp.example:\n    users:\n        ada:\n    user: ada\n";
const PROXY = "http://ada:s3cr3t-pa55@proxy.corp.example:3128";
const GHE_API = "https://ghe.corp.example/api/v3";

/**
 * One fake machine each. `machine` and `project` are the fake-machine options; `dir` makes the folder another way;
 * `prepare` runs before the checks; `check` is passed to launchChecks; `variants` adds the notice's other answers;
 * `slow` is a case that waits for a command's time limit.
 */
const CASES = {
  ready: {},
  "ready, on macOS": { check: { platform: "darwin" } },
  "ready, on Windows: PATH names nothing there": { check: { platform: "win32" } },

  // gh and its login
  "gh not installed": { machine: { gh: null }, variants: true },
  "gh not installed, on macOS": { machine: { gh: null }, check: { platform: "darwin" } },
  "gh and git not installed, on macOS": {
    machine: { gh: null, git: false },
    dir: bareFolder,
    check: { platform: "darwin" },
  },
  "gh not installed, GITHUB_TOKEN set": { machine: { gh: null, env: { GITHUB_TOKEN: "ghp_x" } } },
  "gh not installed, GH_TOKEN set, on Windows": {
    machine: { gh: null, env: { GH_TOKEN: "ghp_x" } },
    check: { platform: "win32" },
  },
  "gh signed out": { machine: { gh: "signed-out" }, variants: true },
  "gh signed out, GH_TOKEN set": { machine: { gh: "signed-out", env: { GH_TOKEN: "ghp_x" } } },
  "gh does not answer in time": {
    slow: true,
    prepare: (m) => program(m, "gh", "exec /bin/sleep 4"),
  },
  "GH_TOKEN over gh's login": { machine: { env: { GH_TOKEN: "ghp_secretValue" } }, variants: true },
  "GITHUB_TOKEN over gh's login": { machine: { env: { GITHUB_TOKEN: "ghp_secretValue" } } },
  "both token variables: GH_TOKEN is named": { machine: { env: { GH_TOKEN: "a", GITHUB_TOKEN: "b" } } },
  "a blank token variable is none": { machine: { env: { GH_TOKEN: "  " } } },
  "one gh account": { machine: { hosts: ONE_ACCOUNT } },
  "two gh accounts": { machine: { hosts: TWO_ACCOUNTS } },
  "three gh accounts, none active": { machine: { hosts: THREE_NO_ACTIVE } },
  "two gh accounts, gh signed out": { machine: { gh: "signed-out", hosts: TWO_ACCOUNTS } },

  // git and the repository
  "git not installed": { machine: { git: false }, dir: bareFolder },
  "git and gh not installed": { machine: { git: false, gh: null }, dir: bareFolder },
  "git does not answer in time": {
    slow: true,
    machine: { git: false },
    dir: bareFolder,
    prepare: (m) => program(m, "git", "exec /bin/sleep 4"),
  },
  "git does not answer in time for origin only": {
    slow: true,
    machine: { git: false },
    dir: (m) => {
      const dir = bareFolder(m);
      execFileSync(REAL_GIT, ["init", "-q", dir]);
      execFileSync(REAL_GIT, ["-C", dir, "remote", "add", "origin", "https://github.com/acme/widgets.git"]);
      return dir;
    },
    prepare: (m) =>
      program(m, "git", `case "$*" in *"get-url origin"*) exec /bin/sleep 4;; esac\nexec "${REAL_GIT}" "$@"`),
  },
  "not a repository": { project: { repo: false }, variants: true },
  "origin on GitLab": { project: { origin: "git@gitlab.com:acme/widgets.git" } },
  "no origin": { project: { origin: null } },
  "origin is a local path": { project: { origin: "/srv/git/widgets.git" } },
  "a host named like GitHub that nobody set up": {
    project: { origin: "https://github.evil.example/team/widgets.git" },
  },
  "a host named like GitHub, over ssh": { project: { origin: "ssh://git@github-ghe.example/team/widgets.git" } },
  "Enterprise: GH_HOST names the origin's host": {
    machine: { env: { GH_HOST: "github.acme.example" } },
    project: { origin: "https://github.acme.example/team/widgets.git" },
    variants: true,
  },
  "Enterprise: gh is signed in to the origin's host": {
    machine: { hosts: CORP_HOSTS },
    project: { origin: "git@git.corp.example:team/widgets.git" },
  },
  "Enterprise: the plugin already reads the origin's host": {
    machine: { env: { RUNNERS_IO_GITHUB_API: "https://git.corp.example/api/v3" } },
    project: { origin: "git@git.corp.example:team/widgets.git" },
  },
  "Enterprise: signed in to it with gh, with its own token variable": {
    machine: {
      hosts: `ghe.corp.example:\n    users:\n        ada:\n    user: ada\n`,
      env: { RUNNERS_IO_GITHUB_API: GHE_API, GH_HOST: "ghe.corp.example", GH_ENTERPRISE_TOKEN: "ghp_x" },
    },
    project: { origin: "https://ghe.corp.example/team/widgets.git" },
  },
  "GitLab is not Enterprise even when GH_HOST names it": {
    machine: { env: { GH_HOST: "gitlab.corp.example" } },
    project: { origin: "https://gitlab.corp.example/team/widgets.git" },
  },
  "a github.com repository while the plugin reads another host": {
    machine: { env: { RUNNERS_IO_GITHUB_API: GHE_API } },
    variants: true,
  },
  "the plugin is set to github.com's own API": {
    machine: { env: { RUNNERS_IO_GITHUB_API: "https://api.github.com" } },
  },
  "the API setting is no address": { machine: { env: { RUNNERS_IO_GITHUB_API: "not an address" } } },
  "the API setting's host cannot be put in a sentence": {
    machine: { env: { RUNNERS_IO_GITHUB_API: "https://[::1]:8443/api/v3" } },
  },
  "no workflow file": { project: { workflows: false }, variants: true },
  "an upstream remote on GitHub": { project: { upstream: "https://github.com/upstream-org/widgets.git" } },
  "an upstream remote that is origin": { project: { upstream: "git@github.com:acme/widgets.git" } },
  "an upstream remote that is not on GitHub": { project: { upstream: "git@gitlab.com:acme/widgets.git" } },

  // the proxy and certificate checks
  "HTTPS_PROXY set": { machine: { env: { HTTPS_PROXY: PROXY } } },
  "https_proxy set": { machine: { env: { https_proxy: PROXY } } },
  "HTTPS_PROXY, and Node.js reads it itself": {
    machine: { env: { HTTPS_PROXY: "http://proxy.corp.example:3128", NODE_USE_ENV_PROXY: "1" } },
    check: { nodeVersion: "24.16.0" },
  },
  "HTTPS_PROXY, on a Node.js that does not read it itself": {
    machine: { env: { HTTPS_PROXY: "http://proxy.corp.example:3128", NODE_USE_ENV_PROXY: "1" } },
  },
  "NO_PROXY names GitHub's host": {
    machine: { env: { HTTPS_PROXY: "http://proxy.corp.example:3128", NO_PROXY: "localhost,.github.com" } },
  },
  "no_proxy names the Enterprise host the plugin reads": {
    machine: {
      env: {
        https_proxy: "http://proxy.corp.example:3128",
        no_proxy: "ghe.corp.example",
        RUNNERS_IO_GITHUB_API: GHE_API,
      },
    },
  },
  "no_proxy names another host": {
    machine: { env: { https_proxy: "http://proxy.corp.example:3128", no_proxy: "ghe.corp.example" } },
  },
  "a SOCKS proxy": {
    machine: { env: { HTTPS_PROXY: "socks5://ada:s3cr3t-pa55@proxy.corp.example:1080" } },
    variants: true,
  },
  "a proxy variable with no address": { machine: { env: { https_proxy: "http://" } } },
  "a SOCKS proxy, with GitHub named in NO_PROXY": {
    machine: { env: { HTTPS_PROXY: "socks5://proxy.corp.example:1080", NO_PROXY: "api.github.com" } },
  },
  "certificate checks off": { machine: { env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" } }, variants: true },
  "NODE_TLS_REJECT_UNAUTHORIZED=1": { machine: { env: { NODE_TLS_REJECT_UNAUTHORIZED: "1" } } },
  "certificate checks off for the tests' own fake GitHub": {
    machine: {
      env: {
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
        RUNNERS_IO_TEST_FAKE_GITHUB: "1",
        RUNNERS_IO_GITHUB_API: "http://127.0.0.1:8790",
      },
    },
  },
  "certificate checks off and an unusable proxy": {
    machine: { env: { NODE_TLS_REJECT_UNAUTHORIZED: "0", HTTPS_PROXY: "socks5://proxy.corp.example:1080" } },
  },

  // the plugin's folders
  "the state folder cannot be written": { prepare: (m) => underAFile(m, "XDG_STATE_HOME"), variants: true },
  "the state folder cannot be written, and there is information to give": {
    project: { workflows: false },
    prepare: (m) => underAFile(m, "XDG_STATE_HOME"),
  },
  "the cache folder cannot be written": { prepare: (m) => underAFile(m, "XDG_CACHE_HOME") },
  "the plugin's own data folder cannot be written": { prepare: (m) => underAFile(m, "CLAUDE_PLUGIN_DATA") },
  "state and cache folders cannot be written": {
    prepare: (m) => {
      underAFile(m, "XDG_STATE_HOME");
      m.env.XDG_CACHE_HOME = join(m.root, "a-file", "cache");
    },
  },
  "a data folder that can be written": { prepare: (m) => (m.env.CLAUDE_PLUGIN_DATA = join(m.root, "plugin-data")) },
  "a data folder named by a relative path is not looked at": { machine: { env: { CLAUDE_PLUGIN_DATA: "a-file/x" } } },

  // live CI events
  "on Bedrock": { machine: { env: { CLAUDE_CODE_USE_BEDROCK: "1" } }, variants: true },
  "on Bedrock by Mantle": { machine: { env: { CLAUDE_CODE_USE_MANTLE: "true" } } },
  "on Vertex": { machine: { env: { CLAUDE_CODE_USE_VERTEX: "YES" } } },
  "on Foundry": { machine: { env: { CLAUDE_CODE_USE_FOUNDRY: "on" } } },
  "on Vertex, started with the channel flag": {
    machine: { env: { CLAUDE_CODE_USE_VERTEX: "1" } },
    check: { launchState: "on" },
  },
  "on Vertex, started without the flag": {
    machine: { env: { CLAUDE_CODE_USE_VERTEX: "1" } },
    check: { launchState: "off" },
  },
  "on Vertex, headless": { machine: { env: { CLAUDE_CODE_USE_VERTEX: "1" } }, check: { launchState: "headless" } },
  "on Vertex, launch unknown": { machine: { env: { CLAUDE_CODE_USE_VERTEX: "1" } }, check: { launchState: "unknown" } },
  "a provider variable that is off": {
    machine: { env: { CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_VERTEX: "no" } },
  },
  "an API key is no reason": { machine: { env: { ANTHROPIC_API_KEY: "sk-ant-not-a-real-key" } } },
  "managed settings that do not name channels": {
    prepare: (m) => managed(m, "managed-settings.json", { permissions: { deny: ["Read(./.env)"] } }),
    variants: true,
  },
  "managed settings that switch channels off, started with the flag": {
    prepare: (m) => managed(m, "managed-settings.json", { channelsEnabled: false }),
    check: { launchState: "on" },
  },
  "managed settings that switch channels on": {
    prepare: (m) => managed(m, "managed-settings.json", { channelsEnabled: true }),
  },
  "managed settings: a drop-in switches channels on": {
    prepare: (m) => {
      mkdirSync(join(m.env.RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR, "managed-settings.d"));
      managed(m, "managed-settings.json", { channelsEnabled: false });
      managed(m, "managed-settings.d/10-channels.json", { channelsEnabled: true });
      managed(m, "managed-settings.d/.30-hidden.json", { channelsEnabled: false });
      managed(m, "managed-settings.d/40-notes.txt", { channelsEnabled: false });
    },
  },
  "managed settings: the later drop-in wins": {
    prepare: (m) => {
      mkdirSync(join(m.env.RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR, "managed-settings.d"));
      managed(m, "managed-settings.d/10-channels.json", { channelsEnabled: true });
      managed(m, "managed-settings.d/20-off.json", { channelsEnabled: false });
    },
  },
  "managed settings that cannot be read": { prepare: (m) => managed(m, "managed-settings.json", "{ not json") },
  "managed settings that are a list": { prepare: (m) => managed(m, "managed-settings.json", ["channelsEnabled"]) },
  "on Bedrock with managed settings": {
    machine: { env: { CLAUDE_CODE_USE_BEDROCK: "1" } },
    prepare: (m) => managed(m, "managed-settings.json", {}),
  },

  // what GitHub answered
  "GitHub answered well": { prepare: (m) => record(m, "ok", { source: "gh" }) },
  "gh's login refused": { prepare: (m) => record(m, "token_rejected", { source: "gh" }), variants: true },
  "gh's login refused, and gh signed in again since": {
    machine: { hosts: ONE_ACCOUNT },
    prepare: (m) => {
      record(m, "token_rejected", { source: "gh" });
      utimesSync(join(m.root, "gh", "hosts.yml"), (T0 + 60_000) / 1000, (T0 + 60_000) / 1000);
    },
  },
  "gh's login refused, and gh's file is older": {
    machine: { hosts: ONE_ACCOUNT },
    prepare: (m) => {
      record(m, "token_rejected", { source: "gh" });
      utimesSync(join(m.root, "gh", "hosts.yml"), (T0 - 60_000) / 1000, (T0 - 60_000) / 1000);
    },
  },
  "a variable's token refused": {
    machine: { env: { GH_TOKEN: "ghp_x" } },
    prepare: (m) => record(m, "token_rejected", { source: "env" }),
  },
  "a variable's token refused, and the variable is gone": {
    prepare: (m) => record(m, "token_rejected", { source: "env" }),
  },
  "a certificate that does not verify": { prepare: (m) => record(m, "cert_error", { source: "gh" }) },
  "no repo scope": { prepare: (m) => record(m, "no_repo_scope", { source: "gh" }) },
  "no repo scope, on an Enterprise host": {
    machine: { env: { RUNNERS_IO_GITHUB_API: GHE_API } },
    project: { origin: "https://ghe.corp.example/team/widgets.git" },
    prepare: (m) => record(m, "no_repo_scope", { source: "gh" }),
  },
  "single sign-on not authorised": {
    prepare: (m) => record(m, "sso", { source: "gh", owner: ownerKey("Secret-Org") }),
  },
  "reads refused with a variable's token": {
    machine: { env: { GH_TOKEN: "ghp_x" } },
    prepare: (m) => record(m, "forbidden", { source: "env", owner: ownerKey("acme") }),
  },
  "reads refused with gh's login": { prepare: (m) => record(m, "forbidden", { source: "gh" }) },
  "a fork GitHub reported for this project": {
    prepare: (m, dir) => record(m, "fork", { project: projectKey(dir) }),
  },
  "a fork GitHub reported for this project, with an upstream remote": {
    project: { upstream: "https://github.com/upstream-org/widgets.git" },
    prepare: (m, dir) => record(m, "fork", { project: projectKey(dir) }),
  },
  "a fork GitHub reported for another project": {
    prepare: (m) => record(m, "fork", { project: projectKey("/work/other") }),
  },
  "a good answer beside a refusal": {
    prepare: (m) => {
      record(m, "ok", { source: "gh" });
      record(m, "sso", { source: "gh", owner: ownerKey("org-a") });
    },
  },
  "every refusal at once": {
    machine: { gh: "signed-out", env: { GITHUB_TOKEN: "ghp_x" } },
    project: { workflows: false },
    prepare: (m, dir) => {
      for (const kind of ["token_rejected", "cert_error", "no_repo_scope", "sso", "forbidden"])
        record(m, kind, { source: "env", owner: ownerKey("acme") });
      record(m, "fork", { project: projectKey(dir) });
    },
    variants: true,
  },
  "an answer older than a week": {
    prepare: (m) => recordFirstCall(m.env, "cert_error", { source: "gh", now: T0 - 8 * 24 * 60 * 60_000 }),
  },
  "a record that is a symlink": {
    prepare: (m) => {
      mkdirSync(stateRoot(m.env), { recursive: true });
      writeFileSync(
        join(m.root, "elsewhere.json"),
        JSON.stringify({ kinds: { cert_error: { n: 1, first: T0, last: T0 } } }),
      );
      symlinkSync(join(m.root, "elsewhere.json"), join(stateRoot(m.env), "first-call.json"));
    },
  },

  // what was said and declined
  "offers off, with a blocker": { machine: { gh: null, env: { RUNNERS_IO_NO_SETUP_CHECKS: "1" } } },
  "offers off, with less than a blocker": {
    machine: { env: { RUNNERS_IO_NO_SETUP_CHECKS: "1", GH_TOKEN: "ghp_x" } },
    project: { workflows: false },
  },
  "a blocker the user said no to": {
    machine: { gh: null },
    prepare: (m) => recordDecline(m.env, ["gh_missing"], T0),
  },
  "one of two fixes declined": {
    machine: { gh: "signed-out" },
    project: { origin: "https://github.acme.example/team/widgets.git" },
    prepare: (m) => {
      m.env.GH_HOST = "github.acme.example";
      recordDecline(m.env, ["enterprise_host"], T0);
    },
  },
  "a no from more than 7 days ago": {
    machine: { env: { GH_HOST: "github.acme.example" } },
    project: { origin: "https://github.acme.example/team/widgets.git" },
    prepare: (m) => recordDecline(m.env, ["enterprise_host"], T0 - 8 * 24 * 60 * 60_000),
  },
  "information already said in this project": {
    project: { workflows: false },
    prepare: (m, dir) => markSaid(m.env, projectKey(dir), ["no_workflows"], T0),
  },
  "several things at once": {
    machine: {
      gh: "signed-out",
      hosts: TWO_ACCOUNTS,
      env: { HTTPS_PROXY: "socks5://p:1", CLAUDE_CODE_USE_FOUNDRY: "1" },
    },
    project: { workflows: false, upstream: "https://github.com/upstream-org/widgets.git" },
    variants: true,
  },
  "the project folder comes from CLAUDE_PROJECT_DIR": {
    project: { workflows: false },
    prepare: (m, dir) => (m.env.CLAUDE_PROJECT_DIR = dir),
    cwd: (m) => m.root,
  },
};

/** Everything one case answers, with its paths made fixed. */
async function answers(c) {
  const m = fakeMachine(c.machine);
  roots.push(m.root);
  const dir = c.dir ? c.dir(m) : project(m, c.project);
  c.prepare?.(m, dir);
  const { platform = "linux", launchState, nodeVersion = NODE } = c.check ?? {};
  const launch = await launchChecks({ env: m.env, projectDir: dir, platform, launchState, nodeVersion });
  const firstCall = firstCallRows(readFirstCall(m.env, NOW), { env: m.env, projectDir: dir, platform });
  const rows = mergeRows(launch, firstCall);
  const out = {
    launch,
    firstCall,
    findings: findings(rows).map((r) => r.id),
    table: renderTable(rows),
    notice: setupNotice(rows, { pluginRoot: ROOT, project: KEY, now: NOW }),
  };
  if (c.variants) {
    const declined = Object.fromEntries(findings(rows).map((r) => [r.id, T0]));
    out.noticeOptOut = setupNotice(rows, { optOut: true, pluginRoot: ROOT, project: KEY, now: NOW });
    out.noticeNoMemory = setupNotice(rows, { canRemember: false, pluginRoot: ROOT, project: KEY, now: NOW });
    out.noticeDeclined = setupNotice(rows, { state: { declined, said: {} }, pluginRoot: ROOT, project: KEY, now: NOW });
    out.noticeNoRoot = setupNotice(rows, { project: KEY, now: NOW });
  }
  const input = { cwd: c.cwd ? c.cwd(m) : dir };
  out.setupFor = await setupFor(input, m.env, { platform, now: NOW, pluginRoot: ROOT, launchState });
  if (!c.slow)
    out.setupForAgain = await setupFor(input, m.env, { platform, now: NOW + 1000, pluginRoot: ROOT, launchState });
  out.files = {
    "first-call.json": stateFile(m, "first-call.json"),
    "setup-checks.json": stateFile(m, "setup-checks.json"),
  };
  return fixed(out, m, dir);
}

/** The two record files after each step of a fixed run of writes. */
function recordFiles() {
  const m = fakeMachine();
  roots.push(m.root);
  const steps = [];
  const step = (name, result) =>
    steps.push({
      step: name,
      result,
      "first-call.json": stateFile(m, "first-call.json"),
      "setup-checks.json": stateFile(m, "setup-checks.json"),
    });
  const a = ownerKey("org-a");
  const b = ownerKey("org-b");
  const p = projectKey("/work/fork");
  step("a refusal", recordFirstCall(m.env, "token_rejected", { source: "gh", now: T0 }));
  step("the same again", recordFirstCall(m.env, "token_rejected", { source: "env", now: T0 + 1000 }));
  step("sso, org a", recordFirstCall(m.env, "sso", { source: "gh", owner: a, now: T0 }));
  step("sso, org b", recordFirstCall(m.env, "sso", { source: "gh", owner: b, now: T0 + 1 }));
  step("sso, org a again", recordFirstCall(m.env, "sso", { source: "gh", owner: a, now: T0 + 2 }));
  step("an owner that is no key", recordFirstCall(m.env, "forbidden", { owner: "acme", now: T0 }));
  step("a fork", recordFirstCall(m.env, "fork", { project: p, now: T0 }));
  step("a fork with no project", recordFirstCall(m.env, "fork", { now: T0 }));
  step("a fork with a project that is no key", recordFirstCall(m.env, "fork", { project: "/work/fork", now: T0 }));
  step("a kind that is not one", recordFirstCall(m.env, "made_up_kind", { now: T0 }));
  step("ok", recordFirstCall(m.env, "ok", { source: "gh", now: T0 + 5 }));
  step("read", readFirstCall(m.env, T0 + 10));
  step("clear nothing there", clearFirstCall(m.env, ["cert_error"], { now: T0 + 10 }));
  step("clear sso for an owner not listed", clearFirstCall(m.env, ["sso"], { owner: ownerKey("org-c"), now: T0 + 10 }));
  step("clear sso for org a", clearFirstCall(m.env, ["sso"], { owner: a, now: T0 + 10 }));
  step("clear sso for org b", clearFirstCall(m.env, ["sso"], { owner: b, now: T0 + 10 }));
  step(
    "clear forbidden for an owner, where none is listed",
    clearFirstCall(m.env, ["forbidden"], { owner: a, now: T0 + 10 }),
  );
  step(
    "clear the fork in another project",
    clearFirstCall(m.env, ["fork"], { project: projectKey("/x"), now: T0 + 10 }),
  );
  step("clear the fork with no project", clearFirstCall(m.env, ["fork"], { now: T0 + 10 }));
  step(
    "clear the fork and the refusal",
    clearFirstCall(m.env, ["fork", "token_rejected"], { project: p, now: T0 + 10 }),
  );
  step("a week on", readFirstCall(m.env, T0 + 8 * 24 * 60 * 60_000));
  step("a record from the future", readFirstCall(m.env, T0 - 120_000));
  step("decline", recordDecline(m.env, ["gh_missing", "rm -rf ~", "enterprise_host"], T0));
  step("decline nothing valid", recordDecline(m.env, ["rm -rf ~"], T0));
  step("decline none", recordDecline(m.env, [], T0));
  step("said", markSaid(m.env, p, ["no_workflows", "Not An Id"], T0 + 1));
  step("said more", markSaid(m.env, p, ["live_events"], T0 + 2));
  step("said in a project that is no key", markSaid(m.env, "/work/fork", ["no_workflows"], T0));
  step("said nothing", markSaid(m.env, p, [], T0));
  step("read setup state", readSetupState(m.env));
  writeFileSync(
    join(stateRoot(m.env), "setup-checks.json"),
    JSON.stringify({
      declined: { gh_missing: "then", ok_id: 5, "Bad Id": 6 },
      said: { nokey: { a_b: 1 }, [p]: { a_b: 1, c_d: null } },
    }),
  );
  step("a setup file somebody else wrote", readSetupState(m.env));
  writeFileSync(
    join(stateRoot(m.env), "first-call.json"),
    JSON.stringify({
      kinds: {
        token_rejected: { n: "many", first: 1, last: 2 },
        run_this: { n: 1, first: T0, last: T0 },
        sso: { n: 2.7, first: T0, last: T0, source: "elsewhere", owners: ["acme", a, 5] },
        fork: { n: 1, first: T0, last: T0 },
      },
      projects: {
        nokey: { fork: { n: 1, first: T0, last: T0 } },
        [p]: { fork: { n: 0, first: T0, last: T0 }, ok: { n: 1, first: T0, last: T0 } },
      },
    }),
  );
  step("a record somebody else wrote", readFirstCall(m.env, T0));
  return fixed(steps, m, m.root);
}

/** The small readers, each on a few inputs. */
function readers() {
  const env = (e) => ({ HOME: "/home/ada", ...e });
  return {
    ghAccounts: [
      ONE_ACCOUNT,
      TWO_ACCOUNTS,
      THREE_NO_ACTIVE,
      CORP_HOSTS,
      "",
      "# none\n\n",
      "github.com:\n  user: 'ada'\n",
    ]
      .map((text) => ghAccounts(text))
      .concat([
        ghAccounts(
          "github.com:\n    oauth_token: gho_oldStyleToken\n    user: ada\n    git_protocol: ssh\ngit.corp.example:\n  users:\n    bo:\n      oauth_token: gho_x\n    cy:\n  user: cy\n",
        ),
        ghAccounts(null),
      ]),
    remoteHost: [
      "git@GitLab.com:acme/w.git",
      "https://user@github.acme.example:8443/team/w.git",
      "ssh://git@bitbucket.org/acme/w.git",
      "/srv/git/w.git",
      "file:///srv/git/w.git",
      "C:\\repos\\w",
      "https://github.com/acme/w",
      "",
      null,
    ].map((url) => remoteHost(url)),
    tokenVariable: [
      {},
      { GH_TOKEN: "x" },
      { GITHUB_TOKEN: "x" },
      { GH_TOKEN: " ", GITHUB_TOKEN: "x" },
      { GH_ENTERPRISE_TOKEN: "x" },
      { RUNNERS_IO_GITHUB_API: GHE_API, GH_TOKEN: "x" },
      { RUNNERS_IO_GITHUB_API: GHE_API, GH_HOST: "GHE.corp.example", GITHUB_ENTERPRISE_TOKEN: "x" },
      { RUNNERS_IO_GITHUB_API: GHE_API, GH_HOST: "other.example", GH_ENTERPRISE_TOKEN: "x" },
    ].map((e) => tokenVariable(e)),
    loginHost: [
      {},
      { RUNNERS_IO_GITHUB_API: GHE_API },
      { RUNNERS_IO_GITHUB_API: "https://h.example:8443/api" },
      { RUNNERS_IO_GITHUB_API: "no" },
    ].map((e) => loginHost(e)),
    ghConfigDir: [
      [env({}), "linux"],
      [env({ GH_CONFIG_DIR: "/etc/gh" }), "linux"],
      [env({ XDG_CONFIG_HOME: "/cfg" }), "darwin"],
      [env({ APPDATA: "/appdata" }), "linux"],
      [env({ APPDATA: "/appdata" }), "win32"],
    ].map(([e, platform]) => ghConfigDir(e, platform)),
    liveEventsBlocker: [
      {},
      { CLAUDE_CODE_USE_BEDROCK: "1" },
      { CLAUDE_CODE_USE_MANTLE: " TRUE " },
      { CLAUDE_CODE_USE_VERTEX: "on", CLAUDE_CODE_USE_FOUNDRY: "1" },
      { CLAUDE_CODE_USE_FOUNDRY: "yes" },
      { CLAUDE_CODE_USE_BEDROCK: "2" },
    ].map((e) => liveEventsBlocker(e)),
    managedChannels: managedChannels(
      { RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR: join(TEST_HOME, "no-such-folder") },
      "linux",
    ),
    projectKey: projectKey("/work/fork"),
    ownerKey: [ownerKey("Acme"), ownerKey("acme")],
  };
}

/** The command line on a ready machine, where no answer depends on the system the test runs on. */
function commandLine() {
  const m = fakeMachine();
  roots.push(m.root);
  const dir = project(m);
  recordFirstCall(m.env, "ok", { source: "gh" });
  const env = { ...m.env, CLAUDE_PROJECT_DIR: dir };
  const run = (...args) => {
    const r = spawnSync(process.execPath, [READINESS, ...args], { env, encoding: "utf8", timeout: 15_000 });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const out = {
    check: run("check"),
    decline: run("decline", "enterprise_host", "gh_missing"),
    "decline, no id": run("decline"),
    "decline, no valid id": run("decline", "rm -rf ~"),
    "no command": run(),
    "another command": run("fix"),
  };
  out.declined = Object.keys(readSetupState(m.env).declined);
  return fixed(out, m, dir);
}

const REF = /^#[0-9a-f]{12}$/;
/** The longest value that is written where it is used. */
const INLINE_CHARS = 48;

/**
 * `value` with every long or repeated part moved into `parts` and named by a hash of its content. Text of several
 * lines is kept as a list of its lines.
 */
function pack(value, parts) {
  let packed = value;
  if (typeof value === "string") {
    assert.equal(REF.test(value), false, `an answer that reads like a part's name: ${value}`);
    if (value.includes("\n")) packed = { "#lines": value.split("\n").map((line) => pack(line, parts)) };
  } else if (Array.isArray(value)) packed = value.map((item) => pack(item, parts));
  else if (value && typeof value === "object")
    packed = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pack(item, parts)]));
  const json = JSON.stringify(packed);
  if (json === undefined || json.length <= INLINE_CHARS) return packed;
  const name = `#${createHash("sha256").update(json).digest("hex").slice(0, 12)}`;
  assert.equal(JSON.stringify(parts[name] ?? packed), json, `two parts named ${name}`);
  parts[name] = packed;
  return name;
}

/** A packed value as it was. */
function unpack(packed, parts) {
  if (typeof packed === "string") return REF.test(packed) ? unpack(parts[packed], parts) : packed;
  if (Array.isArray(packed)) return packed.map((item) => unpack(item, parts));
  if (!packed || typeof packed !== "object") return packed;
  if (Array.isArray(packed["#lines"])) return packed["#lines"].map((line) => unpack(line, parts)).join("\n");
  return Object.fromEntries(Object.entries(packed).map(([key, item]) => [key, unpack(item, parts)]));
}

/** The pinned file's content: each section's fields packed, and the parts in the order of their names. */
function pinnedFile(sections) {
  const parts = {};
  const out = {};
  for (const [section, fields] of Object.entries(sections))
    out[section] = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, pack(value, parts)]));
  out.parts = Object.fromEntries(Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : 1)));
  return out;
}

const text = (value) => `${JSON.stringify(value, null, 2)}\n`;

test("every fake machine's rows, table, notice and files are what they were", async () => {
  const machines = {};
  const names = Object.keys(CASES);
  // The cases that wait for a time limit wait together.
  const slow = await Promise.all(names.filter((n) => CASES[n].slow).map(async (n) => [n, await answers(CASES[n])]));
  const waited = new Map(slow);
  for (const name of names) machines[name] = waited.get(name) ?? (await answers(CASES[name]));
  assert.ok(names.length >= 100, `${names.length} machines`);
  const value = pinnedFile({
    machines,
    others: { recordFiles: recordFiles(), readers: readers(), commandLine: commandLine() },
  });
  assert.deepEqual(unpack(value.machines, value.parts), JSON.parse(JSON.stringify(machines)), "packing loses nothing");
  if (process.env.UPDATE_PINNED === "1") writeFileSync(PINNED, text(value));
  const want = JSON.parse(readFileSync(PINNED, "utf8"));
  // Machine by machine first, so a difference names its machine; then the whole text, so nothing is left out.
  for (const name of names) assert.deepEqual(machines[name], unpack(want.machines[name], want.parts), name);
  assert.equal(text(value), readFileSync(PINNED, "utf8"), "differs from test/support/pinned/readiness.json");
});
