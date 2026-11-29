// @ts-check
// gh's own list of accounts, read from its hosts.yml by name only. Nothing is run, and no token is looked at.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { homeDir } from "../paths.mjs";
import { MAX_SMALL_FILE_BYTES } from "./store.mjs";

/** @typedef {import("../paths.mjs").Env} Env */
/** @typedef {{ users: string[], active: string | null }} HostAccounts */
/** @typedef {{ indent: number, key: string, value: string }} Entry */
/** @typedef {{ host: HostAccounts | null, inUsers: boolean, usersIndent: number, childIndent: number }} Place */

const LOGIN = /^[A-Za-z0-9_-]{1,60}$/;

/**
 * gh's settings folder, the way gh picks it.
 *
 * @param {Env} [env]
 * @param {string} [platform]
 * @returns {string}
 */
export function ghConfigDir(env = process.env, platform = process.platform) {
  if (env.GH_CONFIG_DIR) return env.GH_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "gh");
  const appData = env.APPDATA ?? env.AppData;
  if (platform === "win32" && appData) return join(appData, "GitHub CLI");
  return join(homeDir(env), ".config", "gh");
}

/**
 * A line's key, value and indentation, or null for a blank line, a comment, or a line that is no `key: value`.
 *
 * @param {string} line
 * @returns {Entry | null}
 */
function entryOf(line) {
  if (!line.trim() || line.trim().startsWith("#")) return null;
  const m = /^\s*([A-Za-z0-9._:-]+?):\s*(.*)$/.exec(line);
  return m ? { indent: line.length - line.trimStart().length, key: m[1], value: m[2] } : null;
}

/**
 * Reads one line below a host: a login under `users:`, the start of that list, or the active `user`.
 *
 * @param {Place} at
 * @param {HostAccounts} host
 * @param {Entry} entry
 */
function underHost(at, host, entry) {
  if (at.inUsers && entry.indent > at.usersIndent) {
    if (at.childIndent < 0) at.childIndent = entry.indent;
    if (entry.indent === at.childIndent && LOGIN.test(entry.key)) host.users.push(entry.key);
    return;
  }
  at.inUsers = false;
  if (entry.key === "users" && entry.value === "") {
    at.inUsers = true;
    at.usersIndent = entry.indent;
    at.childIndent = -1;
  } else if (entry.key === "user") {
    const name = entry.value.replace(/^["']|["']$/g, "");
    if (LOGIN.test(name)) host.active = name;
  }
}

/**
 * The hosts gh is signed in to, and each one's accounts, from the text of gh's hosts.yml. Only names are read: a
 * token an older gh kept in the file is never looked at. The file is small and regular, so this reads its
 * indentation and needs no YAML parser.
 *
 * @param {unknown} text
 * @returns {Record<string, HostAccounts>}
 */
export function ghAccounts(text) {
  /** @type {Record<string, HostAccounts>} */
  const hosts = {};
  /** @type {Place} */
  const at = { host: null, inUsers: false, usersIndent: 0, childIndent: -1 };
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const entry = entryOf(line);
    if (!entry) continue;
    if (entry.indent === 0) {
      at.host = { users: [], active: null };
      hosts[entry.key.toLowerCase()] = at.host;
      at.inUsers = false;
    } else if (at.host) underHost(at, at.host, entry);
  }
  return hosts;
}

/**
 * gh's accounts on this machine, and when its file last changed (ms), which is when gh was last signed in or out.
 *
 * @param {Env} env
 * @param {string} platform
 * @returns {{ hosts: Record<string, HostAccounts>, changedAt: number | null }}
 */
export function readGhHosts(env, platform) {
  const file = join(ghConfigDir(env, platform), "hosts.yml");
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_SMALL_FILE_BYTES) return { hosts: {}, changedAt: null };
    return { hosts: ghAccounts(readFileSync(file, "utf8")), changedAt: st.mtimeMs };
  } catch {
    return { hosts: {}, changedAt: null };
  }
}
