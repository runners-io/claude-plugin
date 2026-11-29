// @ts-check
// The plugin's own files: in a folder that is this user's and nobody else's, written whole or not at all.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { MachineError } from "./errors.mjs";

/** This process's user, or undefined where the platform has none (Windows). */
export const OWN_UID = process.getuid?.();

/**
 * Why a folder is not this user's own, or null: a symlink, not a folder, or another user's.
 *
 * @param {string} dir
 * @param {number | undefined} uid
 * @returns {string | null}
 */
function notOwn(dir, uid) {
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) return `${dir} is not a plain folder`;
  if (uid !== undefined && stat.uid !== uid) return `${dir} belongs to another user`;
  return null;
}

/**
 * Whether `dir` is a real folder (not a symlink) owned by this user. Throws when it cannot be read at all.
 *
 * @param {string} dir
 * @param {number | undefined} [uid]
 * @returns {boolean}
 */
export function isOwnFolder(dir, uid = OWN_UID) {
  return notOwn(dir, uid) === null;
}

/**
 * Throws a MachineError unless `dir` is a real folder (not a symlink) owned by this user.
 *
 * @param {string} dir
 * @param {number | undefined} [uid]
 */
export function requireOwnFolder(dir, uid = OWN_UID) {
  const why = notOwn(dir, uid);
  if (why) throw new MachineError(why);
}

/**
 * Makes `dir` if it is missing, requires it to be this user's own, then closes it to everybody else (0700). The check
 * comes before the chmod, which would follow a symlink. Its parent must exist.
 *
 * @param {string} dir
 * @param {number | undefined} [uid]
 */
export function ensureOwnFolder(dir, uid = OWN_UID) {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
  }
  requireOwnFolder(dir, uid);
  chmodSync(dir, 0o700);
}

/**
 * Writes a 0600 file in one step: to a new file beside it, then renamed over it, so a reader never sees half a file
 * and nothing is written through a symlink (a rename replaces the link itself). Throws when it cannot, leaving no
 * part-written file behind.
 *
 * @param {string} file
 * @param {string} text
 */
export function writeFileAtomic(file, text) {
  const part = join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    writeFileSync(part, text, { mode: 0o600, flag: "wx" });
    renameSync(part, file);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
}
