// @ts-check
// The setup checks' small JSON files in the plugin's state folder, and the hashes their entries are filed under. A file
// is read only when it is this user's own, small and no symlink, and is written 0600 in a 0700 folder in one step.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { isOwnFolder, writeFileAtomic } from "../private-fs.mjs";

/** The most a command may print, and the largest state or `gh` hosts file that is read. */
export const MAX_SMALL_FILE_BYTES = 256 * 1024;

const KEY = /^[0-9a-f]{16}$/;

/**
 * Whether a value is a key as projectKey and ownerKey make one.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isKey(value) {
  return KEY.test(String(value));
}

/**
 * A project folder as 16 hex characters: what a per-project answer is filed under, so no file names a folder.
 *
 * @param {string} dir
 * @returns {string}
 */
export function projectKey(dir) {
  return createHash("sha256")
    .update(resolve(String(dir)))
    .digest("hex")
    .slice(0, 16);
}

/**
 * An organisation or user name as 16 hex characters: enough to tell two apart, and not the name.
 *
 * @param {string} owner
 * @returns {string}
 */
export function ownerKey(owner) {
  return createHash("sha256").update(String(owner).toLowerCase()).digest("hex").slice(0, 16);
}

/**
 * The object a state file holds, or null: no folder, not this user's, too large, a symlink, or not a JSON object.
 *
 * @param {string | null} root
 * @param {string} name
 * @returns {Record<string, unknown> | null}
 */
export function readJson(root, name) {
  try {
    if (!root || !isOwnFolder(root)) return null;
    const st = lstatSync(join(root, name));
    if (!st.isFile() || st.size > MAX_SMALL_FILE_BYTES || (process.getuid !== undefined && st.uid !== process.getuid()))
      return null;
    const value = JSON.parse(readFileSync(join(root, name), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * A 0600 file in a 0700 folder of this user's, replaced in one step, never through a symlink. false: not written.
 *
 * @param {string | null} root
 * @param {string} name
 * @param {unknown} value
 * @returns {boolean}
 */
export function writeJson(root, name, value) {
  if (!root) return false;
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!isOwnFolder(root)) return false;
    writeFileAtomic(join(root, name), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
