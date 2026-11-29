// @ts-check
// Where the plugin keeps its files. One rule for the hooks, the setup checks, the skills and the channel, so that each
// finds what another wrote.
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** @typedef {Record<string, string | undefined>} Env */

const FOLDER = "runners-io";

/**
 * The user's home folder: HOME when it is an absolute path, else what the system says.
 *
 * @param {Env} [env]
 * @returns {string}
 */
export function homeDir(env = process.env) {
  return env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
}

/**
 * An XDG base folder: the variable when it is an absolute path (a relative one is ignored, as the XDG specification
 * says), else its default under the home folder.
 *
 * @param {string | undefined} value
 * @param {Env} env
 * @param {string[]} fallback
 * @returns {string}
 */
function xdg(value, env, ...fallback) {
  return value && isAbsolute(value) ? value : join(homeDir(env), ...fallback);
}

/**
 * The state folder, for what must outlive a cache: `$XDG_STATE_HOME/runners-io`, else `~/.local/state/runners-io`, or
 * null when there is no absolute path. Not the folder Claude Code gives a plugin: only some callers are given that
 * variable, and all must find the same files. `systemHome: false` takes a home folder only from `env`.
 *
 * @param {Env} [env]
 * @param {{ systemHome?: boolean }} [options]
 * @returns {string | null}
 */
export function stateRoot(env = process.env, { systemHome = true } = {}) {
  const named = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME);
  if (!named && !systemHome && !(env.HOME && isAbsolute(env.HOME))) return null;
  const root = join(xdg(env.XDG_STATE_HOME, env, ".local", "state"), FOLDER);
  return isAbsolute(root) ? root : null;
}

/**
 * The cache folder, for what can be read again: `$XDG_CACHE_HOME/runners-io`, else `~/.cache/runners-io`. The hook
 * hands pull requests to the channel through it, and sessions share their GitHub reads in it.
 *
 * @param {Env} [env]
 * @returns {string}
 */
export function cacheRoot(env = process.env) {
  return join(xdg(env.XDG_CACHE_HOME, env, ".cache"), FOLDER);
}
