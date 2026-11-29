// @ts-check
// What the launch checks read, gathered once: the programs on PATH, what git and gh answer, and gh's accounts. Local,
// with no network call. Each command has its own time limit and they run side by side.
import { repoOfRemote } from "../github-names.mjs";
import { findProgram } from "../programs.mjs";
import { readsGitHubCom } from "../proxy.mjs";
import { readGhHosts } from "../readiness/gh-hosts.mjs";
import { ENTERPRISE_TOKEN_VARS, loginHost, sayable, TOKEN_VARS, tokenVariable } from "../readiness/host.mjs";
import { MAX_SMALL_FILE_BYTES } from "../readiness/store.mjs";
import { run as runProgram } from "../run.mjs";

/** @typedef {import("../paths.mjs").Env} Env */
/** @typedef {import("../readiness/rows.mjs").Row} Row */
/** @typedef {{ ok: boolean, timedOut: boolean, said: boolean, stdout: string }} Answer */
/**
 * What every check is handed.
 *
 * @typedef {object} Facts
 * @property {Env} env
 * @property {string} platform
 * @property {string | undefined} launchState How the session was started, when the caller knows.
 * @property {string} nodeVersion
 * @property {string} host The GitHub host whose login is used.
 * @property {string} hostSaid That host as it may be put into a sentence or a command.
 * @property {string} api The address GitHub's API is asked at.
 * @property {string | null} gh gh's path, or null when it is not installed.
 * @property {string | null} git git's path, or null when it is not installed.
 * @property {string | null} tokenVar The variable whose token stands in for gh's login, or null.
 * @property {Answer | null} stored What gh answered when asked for its own stored login.
 * @property {boolean} signedIn Whether gh holds a login for the host.
 * @property {ReturnType<typeof readGhHosts>} ghHosts gh's accounts.
 * @property {Answer | null} top The repository's top folder.
 * @property {Answer | null} origin The origin remote's address.
 * @property {Answer | null} upstream The upstream remote's address.
 * @property {string | null} onGitHubCom `owner/name` when origin is on github.com.
 * @property {string | null} repo The same, while the plugin reads github.com: the repository that is looked up.
 */
/**
 * One launch check. `needs` are the checks that must be ready for it to run; when one is not, the row is skipped
 * with that check's `unmet` as the reason.
 *
 * @typedef {object} Check
 * @property {string} id The id of its ready row, and the name other checks need it by.
 * @property {string | ((facts: Facts) => string)} label
 * @property {readonly string[]} needs
 * @property {string | ((facts: Facts) => string)} [unmet] Why a check that needs this one is skipped.
 * @property {(facts: Facts, label: string) => Row | null} run Its row, or null when it has nothing to list.
 */
/**
 * @typedef {object} LaunchOptions
 * @property {Env} [env]
 * @property {string} [projectDir]
 * @property {string} [platform]
 * @property {string} [launchState]
 * @property {string} [nodeVersion]
 */

/** How long one command (git, gh) may take, in ms. */
const COMMAND_TIMEOUT_MS = 2500;

/**
 * One command, no shell, a fixed argv and a short limit. `said`: whether it printed anything; the text is not kept.
 *
 * @param {string} file
 * @param {readonly string[]} args
 * @param {{ env: Env, keep?: boolean }} options
 * @returns {Promise<Answer>}
 */
async function run(file, args, { env, keep = true }) {
  const outcome = await runProgram(file, args, { env, timeoutMs: COMMAND_TIMEOUT_MS, maxBuffer: MAX_SMALL_FILE_BYTES });
  const text = outcome.stdout.trim();
  return { ok: outcome.ok, timedOut: outcome.timedOut, said: text !== "", stdout: keep ? text : "" };
}

/**
 * Everything the launch checks read from this machine.
 *
 * @param {LaunchOptions} [options]
 * @returns {Promise<Facts>}
 */
export async function gather({
  env = process.env,
  projectDir = env.CLAUDE_PROJECT_DIR || process.cwd(),
  platform = process.platform,
  launchState,
  nodeVersion = process.versions.node,
} = {}) {
  const host = loginHost(env);
  const hostSaid = sayable(host);
  const gh = findProgram("gh", env, platform);
  const git = findProgram("git", env, platform);
  // gh's own stored login, asked with the token variables taken away: with one set, gh would only say it back.
  const bare = Object.fromEntries(
    Object.entries(env).filter(([k]) => !TOKEN_VARS.includes(k) && !ENTERPRISE_TOKEN_VARS.includes(k)),
  );
  /** @type {(args: string[]) => Promise<Answer | null>} */
  const inFolder = (args) => (git ? run(git, ["-C", projectDir, ...args], { env }) : Promise.resolve(null));
  const [stored, top, origin, upstream] = await Promise.all([
    gh && hostSaid === host
      ? run(gh, ["auth", "token", "--hostname", host], { env: bare, keep: false })
      : Promise.resolve(null),
    inFolder(["rev-parse", "--show-toplevel"]),
    inFolder(["remote", "get-url", "origin"]),
    inFolder(["remote", "get-url", "upstream"]),
  ]);
  const onGitHubCom = origin?.ok ? repoOfRemote(origin.stdout) : null;
  return {
    env,
    platform,
    launchState,
    nodeVersion,
    host,
    hostSaid,
    api: env.RUNNERS_IO_GITHUB_API || "https://api.github.com",
    gh,
    git,
    tokenVar: tokenVariable(env, host),
    stored,
    signedIn: stored ? stored.ok && stored.said : false,
    ghHosts: gh ? readGhHosts(env, platform) : { hosts: {}, changedAt: null },
    top,
    origin,
    upstream,
    onGitHubCom,
    // A github.com repository is looked up only while the plugin reads github.com (proxy.mjs readsGitHubCom).
    repo: readsGitHubCom(env) ? onGitHubCom : null,
  };
}
