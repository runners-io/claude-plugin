// @ts-check
// The GitHub host whose login the plugin uses: its name, the token variable that can stand in for gh's login there,
// and how the user signs in to it.
import { loginHost as loginHostOf } from "../github-names.mjs";

/** @typedef {import("../paths.mjs").Env} Env */

/** The variables whose token is used for github.com in place of gh's login. */
export const TOKEN_VARS = ["GH_TOKEN", "GITHUB_TOKEN"];
/** The same for the GitHub Enterprise host GH_HOST names. */
export const ENTERPRISE_TOKEN_VARS = ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

/** How Claude hands the user a command that only they may run. */
export const USERS_COMMAND =
  "is the user's own command: ask them to type it in the prompt with a leading `!`, so it runs in this session";

/**
 * The GitHub host whose login the channel uses: github.com, or the host of RUNNERS_IO_GITHUB_API.
 *
 * @param {Env} [env]
 * @returns {string}
 */
export function loginHost(env = process.env) {
  try {
    return loginHostOf(env.RUNNERS_IO_GITHUB_API || "https://api.github.com");
  } catch {
    return "github.com";
  }
}

/**
 * The host as it may be put into a sentence or a command: a name GitHub could have, or plain github.com.
 *
 * @param {string} host
 * @returns {string}
 */
export function sayable(host) {
  return /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(host) ? host : "github.com";
}

/**
 * The variable whose token the channel uses in place of gh's login, or null: the channel's own rule (github/auth.ts).
 *
 * @param {Env} [env]
 * @param {string} [host]
 * @returns {string | null}
 */
export function tokenVariable(env = process.env, host = loginHost(env)) {
  const names =
    host === "github.com"
      ? TOKEN_VARS
      : (env.GH_HOST ?? "").trim().toLowerCase() === host.toLowerCase()
        ? ENTERPRISE_TOKEN_VARS
        : [];
  return names.find((n) => (env[n] ?? "").trim()) ?? null;
}

/**
 * The fix for a login that is missing or refused: the user's own sign-in, never a token.
 *
 * @param {string} host
 * @returns {string}
 */
export function signInFix(host) {
  return (
    "Signing in opens a browser and asks for a one-time code, so it " +
    `${USERS_COMMAND}: \`! gh auth login --hostname ${host} --web --scopes repo\`. Never ask for a token, and never put one on a command line.`
  );
}
