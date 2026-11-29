// @ts-check
// What stands between this session and GitHub or Claude Code's channels: a proxy, certificate checks switched off, a
// provider or managed settings that deliver no live CI events, and Windows.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { nodeProxiesItself, proxyFor, sendRefusal } from "../proxy.mjs";
import { found, ready } from "../readiness/rows.mjs";

/** @typedef {import("../paths.mjs").Env} Env */
/** @typedef {import("./facts.mjs").Check} Check */

/** The largest Claude Code settings file that is read. */
const MAX_SETTINGS_BYTES = 1024 * 1024;

/**
 * @type {Check} A proxy between this machine and GitHub: the channel goes through it, as gh does (proxy.mjs).
 */
export const proxyUsable = {
  id: "proxy",
  label: "GitHub is reached directly, or through a proxy the channel can use",
  needs: [],
  run({ env, api, nodeVersion }, label) {
    const route = proxyFor(env, api);
    if (route.kind === "unusable") {
      // Fail closed: with a proxy named that cannot be used, a request sent straight to GitHub would go around it.
      return found(
        "proxy",
        label,
        "blocks",
        `${route.variable} names a proxy the plugin can't use (it uses http:// and https:// proxies only), so it makes no request and CI can't be read.`,
        "Nothing to install. The plugin sends its requests through the http:// or https:// proxy named in `HTTPS_PROXY` (or `https_proxy`), as gh does; it cannot use a SOCKS proxy or a " +
          "proxy configuration (PAC) file, and it never goes around a proxy it was told to use. The user sets the variable to their proxy's http:// or https:// address, or names GitHub's host in " +
          "`NO_PROXY` to reach it directly, in the environment Claude Code starts from, then restarts Claude Code. Never print the variable's value: it can hold a password.",
      );
    }
    if (route.kind === "proxy") {
      // The proxy's host and port only: the variable can also hold the proxy's login, which is never shown.
      const byNode = nodeProxiesItself(env, nodeVersion) ? ", by Node.js itself (NODE_USE_ENV_PROXY=1)" : "";
      return { ...ready("proxy", label), why: `through ${route.proxy.display}, from ${route.variable}${byNode}` };
    }
    if (route.why === "no_proxy")
      return { ...ready("proxy", label), why: `directly: ${route.variable} names GitHub's host` };
    return ready("proxy", label);
  },
};

/**
 * @type {Check} Certificate checks: with them off, whoever answers as GitHub would be handed the login, so it is not
 * sent.
 */
export const certificateChecksOn = {
  id: "tls_checks_off",
  label: "certificate checks are on",
  needs: [],
  run({ env, api }, label) {
    if (sendRefusal(env, api)?.why !== "tls_checks_off") return ready("tls_checks_off", label);
    return found(
      "tls_checks_off",
      label,
      "blocks",
      "NODE_TLS_REJECT_UNAUTHORIZED=0 turns certificate checks off, so the plugin doesn't send your GitHub login and CI can't be read.",
      "Nothing to install. With certificate checks off, anything on the network could answer as GitHub and be handed the login, so the plugin makes no GitHub request. " +
        "The user unsets `NODE_TLS_REJECT_UNAUTHORIZED` in the environment Claude Code starts from, then restarts Claude Code. If it was set because a company network inspects HTTPS, " +
        "the fix that keeps the checks on is `NODE_EXTRA_CA_CERTS` set to the company's root certificate file (PEM; their IT team has it). Never suggest leaving certificate checks off.",
    );
  },
};

// ---- live CI events that cannot arrive --------------------------------------------------------------------------

/**
 * The variables that switch Claude Code to a provider it delivers no channel events on (its Channels documentation).
 * An API key is no reason: a Console API key takes channels.
 */
const PROVIDERS = [
  ["CLAUDE_CODE_USE_BEDROCK", "Amazon Bedrock"],
  ["CLAUDE_CODE_USE_MANTLE", "Amazon Bedrock"],
  ["CLAUDE_CODE_USE_VERTEX", "Google Cloud's Agent Platform (Vertex AI)"],
  ["CLAUDE_CODE_USE_FOUNDRY", "Microsoft Foundry"],
];
/** How Claude Code reads an on/off variable: these four words, in any case. */
const ON = new Set(["1", "true", "yes", "on"]);

/**
 * The provider this session's Claude Code is set to that takes no channels, with the variable that says so, or null.
 *
 * @param {Env} [env]
 * @returns {{ variable: string, provider: string } | null}
 */
export function liveEventsBlocker(env = process.env) {
  for (const [variable, provider] of PROVIDERS)
    if (ON.has((env[variable] ?? "").trim().toLowerCase())) return { variable, provider };
  return null;
}

/**
 * The folder an organisation's managed Claude Code settings file is in, as Claude Code's documentation gives it for
 * each system. RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR is the tests' own: a folder of theirs, so the real machine's
 * settings are never read by a test.
 *
 * @param {Env} env
 * @param {string} platform
 * @returns {string}
 */
function managedSettingsDir(env, platform) {
  if (env.RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR && isAbsolute(env.RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR))
    return env.RUNNERS_IO_TEST_MANAGED_SETTINGS_DIR;
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
  return "/etc/claude-code";
}

/**
 * The object a settings file holds, or null when it cannot be read as one.
 *
 * @param {string} file
 * @returns {Record<string, unknown> | null}
 */
function settingsFile(file) {
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_SETTINGS_BYTES) return null;
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * What the machine's managed settings files say of `channelsEnabled`: true, false, "unset" when none sets it, or null
 * when no file can be read. Read in Claude Code's order: managed-settings.json, then managed-settings.d by name.
 * Settings from the admin console or device management cannot be read here, so "not switched on" is only probable.
 *
 * @param {Env} [env]
 * @param {string} [platform]
 * @returns {boolean | "unset" | null}
 */
export function managedChannels(env = process.env, platform = process.platform) {
  const dir = managedSettingsDir(env, platform);
  const files = [join(dir, "managed-settings.json")];
  try {
    for (const name of readdirSync(join(dir, "managed-settings.d")).sort())
      if (!name.startsWith(".") && name.endsWith(".json")) files.push(join(dir, "managed-settings.d", name));
  } catch {
    // No managed-settings.d folder: the one file is all there is.
  }
  let read = 0;
  /** @type {boolean | "unset"} */
  let value = "unset";
  for (const file of files) {
    const settings = settingsFile(file);
    if (!settings) continue;
    read++;
    if (typeof settings.channelsEnabled === "boolean") value = settings.channelsEnabled;
  }
  return read ? value : null;
}

/**
 * @type {Check} Whether Claude Code can deliver live CI events here at all. A provider that takes no channels is
 * certain, and is said at every launch when `launchState` is "on", else once per project. Managed settings that do
 * not switch channels on are probable, and said once per project. What cannot be read from this machine is never
 * claimed.
 */
export const liveEventsArrive = {
  id: "live_events",
  label: "Claude Code can deliver live CI events here",
  needs: [],
  run({ env, platform, launchState }, label) {
    const blocker = liveEventsBlocker(env);
    if (blocker) {
      const flagOn = launchState === "on";
      return found(
        "live_events",
        label,
        flagOn ? "degrades" : "info",
        `Claude Code is set to use ${blocker.provider} (${blocker.variable}), where live CI events are not available` +
          `${flagOn ? ", so this session's channel flag brings none" : ""}; CI on request (ci_status) still works.`,
        "Nothing to install. Claude Code delivers a channel's events only when it is signed in to Anthropic itself (a claude.ai account or a Claude Console API key), and not on Amazon Bedrock, " +
          "Google Cloud's Agent Platform (Vertex AI) or Microsoft Foundry. Do not offer the channel flag or claude-gh here: neither brings live events. " +
          "When the user asks about CI, read it with the runners-io ci_status tool.",
      );
    }
    const managed = managedChannels(env, platform);
    if (managed !== false && managed !== "unset") return ready("live_events", label);
    return found(
      "live_events",
      label,
      "info",
      "this machine has Claude Code settings managed by an organisation, and they do not switch channels on (channelsEnabled), so live CI events are probably blocked here; CI on request (ci_status) still works.",
      "Nothing for the user to install. Channels are switched on for an organisation by an Owner (in the claude.ai admin console: Organization settings, Claude Code, Channels) or by " +
        "`channelsEnabled: true` in its managed settings. Settings an organisation delivers from the admin console or by device management cannot be read from here and rank above this " +
        "machine's settings file, so this may already be done: when channels are blocked, Claude Code says so in a notice at start. Meanwhile read CI with the runners-io ci_status tool when asked.",
    );
  },
};

/** @type {Check} Windows, where the launch cannot be read: listed there only. */
export const onWindows = {
  id: "windows",
  label: "the launch can be read, and claude-gh can be set up",
  needs: [],
  run({ platform }, label) {
    if (platform !== "win32") return null;
    return found(
      "windows",
      label,
      "degrades",
      "on Windows the plugin can't tell whether live CI events are on, and can't set up the claude-gh command.",
      "Nothing to install. Give the user the plain relaunch command from the launch notice (the one that starts `claude` with the channel flag); do not offer claude-gh here.",
      { once: true },
    );
  },
};
