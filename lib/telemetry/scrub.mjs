// @ts-check
// The privacy boundary: nothing about a failure leaves the machine without passing through here.
//
// A failure that is not the plugin's own is refused (`denied`). Of one that is, three things come out: a class name,
// at most MAX_FRAMES stack lines that name only the plugin's own files, by base name, with `<external>` for the rest,
// and a fingerprint of those. Each is checked against a fixed pattern before it is let through.
//
// Nothing here reads a repository, a path beyond a base name, a login, a token, an error's message or the environment.
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { MACHINE_ERROR_NAME } from "../errors.mjs";

/** The most stack lines a report carries. */
export const MAX_FRAMES = 8;
/** What a stack line outside the plugin's own files is sent as. */
export const EXTERNAL = "<external>";

const ERROR_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/;
const FUNCTION_NAME = /^[A-Za-z_$<][A-Za-z0-9_$.<>]{0,79}$/;
const OWN_FILE = /^[a-z0-9][a-z0-9.-]{0,59}\.mjs$/;
const FRAME = /^[A-Za-z_$<][A-Za-z0-9_$.<>]{0,79} [a-z0-9][a-z0-9.-]{0,59}\.mjs:[1-9][0-9]{0,6}:[1-9][0-9]{0,5}$/;

/** @typedef {Record<string, unknown>} Fields */

// ---- the plugin's own files -----------------------------------------------------------------------------------------

/**
 * The plugin's folder, three levels above where this code runs: lib/telemetry/scrub.mjs as the hooks load it, or
 * channel/dist/runners-io-channel.mjs as the channel's bundle carries it.
 *
 * @returns {string | null}
 */
function pluginRoot() {
  try {
    return dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  } catch {
    return null;
  }
}

/** The plugin's folder, or null when it cannot be worked out. */
export const PLUGIN_ROOT = pluginRoot();

// ---- what is never reported -----------------------------------------------------------------------------------------

/** Names that mean the network, GitHub or a cancelled request failed, or a setting is wrong: not the plugin's code. */
const DENIED_NAMES = new Set([
  "AbortError",
  "TimeoutError",
  "NetworkError",
  "FetchError",
  "HttpError",
  "RequestError",
  "GraphqlResponseError",
  "ResponseStatusCodeError",
  "ConnectTimeoutError",
  "HeadersTimeoutError",
  "BodyTimeoutError",
  "SocketError",
  "RequestAbortedError",
  "ClientClosedError",
  "ClientDestroyedError",
  "SecureProxyConnectionError",
  // Thrown by the plugin on purpose for a setting it refuses, a folder that is not this user's, a proxy that will not
  // carry a request (errors.mjs): the machine's to fix, never the plugin's own fault.
  MACHINE_ERROR_NAME,
  "ConfigError",
]);

/** Codes for a handled answer, the network, and the file system, git and gh on this machine, lower-cased. */
const DENIED_CODES = new Set([
  "auth",
  "retry",
  "not_found",
  "rate_limit",
  "rate_limited",
  "sso",
  "forbidden",
  "unauthorized",
  "offline",
  "econnrefused",
  "econnreset",
  "econnaborted",
  "enotfound",
  "etimedout",
  "eai_again",
  "epipe",
  "ehostunreach",
  "enetunreach",
  "eproto",
  "enoent",
  "eacces",
  "eperm",
  "enospc",
  "erofs",
  "emfile",
  "enfile",
  "eexist",
  "eisdir",
  "enotdir",
  "ebusy",
  "eio",
]);

/** Families of codes: an HTTP status, Node's transport errors, a certificate that did not verify, a channel notice. */
const DENIED_CODE_PATTERN =
  /^(http_[0-9]{3}|err_(tls|ssl|socket|http|http2|network|proxy|stream)_[a-z0-9_]+|und_err_[a-z0-9_]+|cert_[a-z0-9_]+|self_signed_[a-z0-9_]+|unable_to_[a-z0-9_]+|depth_zero_[a-z0-9_]+|channel_[a-z0-9_]+|problem[a-z0-9_]*)$/;
/** Any operating-system error code (ENOTEMPTY, EXDEV, ...), listed above or not. Node's ERR_ codes are not these. */
const ERRNO = /^E[A-Z0-9]+$/;

/**
 * Whether a class name is one that is never reported.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function deniedName(name) {
  return DENIED_NAMES.has(name);
}

/**
 * Whether a code is one that is never reported: listed, of a listed family, or an operating-system error code.
 *
 * @param {unknown} code
 * @returns {boolean}
 */
export function deniedCode(code) {
  if (typeof code !== "string" || code === "") return false;
  const lower = code.toLowerCase();
  return DENIED_CODES.has(lower) || DENIED_CODE_PATTERN.test(lower) || ERRNO.test(code);
}

/**
 * Whether one error, by its own name, code and shape, is not the plugin's fault.
 *
 * @param {Fields} e
 * @returns {boolean}
 */
function deniedOne(e) {
  if (typeof e.name === "string" && DENIED_NAMES.has(e.name)) return true;
  if (deniedCode(e.code)) return true;
  // The operating system answered: a file, a socket or a program on this machine.
  if (typeof e.errno === "number" || typeof e.syscall === "string") return true;
  // An HTTP answer carried on the error, whatever it is called.
  if (typeof e.status === "number" || typeof e.statusCode === "number") return true;
  // A program that was run (git, gh, ps) and failed, was killed or was not there.
  if (typeof e.cmd === "string" || Array.isArray(e.spawnargs) || typeof e.killed === "boolean") return true;
  // Node's fetch names every failed connection this, with the reason in `cause`.
  if (e.name === "TypeError" && e.message === "fetch failed") return true;
  return false;
}

/**
 * True when a failure is not the plugin's own, so it is never sent: checked on the error, on each `cause` behind it and
 * on each member of an AggregateError. Reads names, codes and shapes only.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function denied(error) {
  const seen = new Set();
  /** @type {unknown[]} */
  const queue = [error];
  while (queue.length && seen.size < 16) {
    const next = queue.shift();
    if (next === null || typeof next !== "object" || seen.has(next)) continue;
    seen.add(next);
    const e = /** @type {Fields} */ (next);
    if (deniedOne(e)) return true;
    if (e.cause !== undefined) queue.push(e.cause);
    if (Array.isArray(e.errors)) queue.push(...e.errors.slice(0, 8));
  }
  return false;
}

// ---- what is let through: a class name, frames, a fingerprint -------------------------------------------------------

/**
 * The error's class name when it is shaped like one, else its constructor's, else `Error`. Never its message.
 *
 * @param {unknown} error
 * @returns {string}
 */
export function errorName(error) {
  if (error !== null && typeof error === "object") {
    const e = /** @type {{ name?: unknown, constructor?: { name?: unknown } }} */ (error);
    if (typeof e.name === "string" && ERROR_NAME.test(e.name)) return e.name;
    const made = e.constructor?.name;
    if (typeof made === "string" && ERROR_NAME.test(made)) return made;
  }
  return "Error";
}

/**
 * One stack line as it is sent: `function file.mjs:line:column` for a file of the plugin's, else `<external>`.
 *
 * @param {string} line
 * @param {string | null} root
 * @returns {string}
 */
function frameOf(line, root) {
  const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
  if (!m || !root) return EXTERNAL;
  let file = m[2].replace(/^async /, "");
  try {
    if (file.startsWith("file://")) file = fileURLToPath(file);
  } catch {
    return EXTERNAL;
  }
  if (!isAbsolute(file) || !file.startsWith(root + sep) || file.includes(`${sep}node_modules${sep}`)) return EXTERNAL;
  const name = basename(file);
  if (!OWN_FILE.test(name)) return EXTERNAL;
  let fn = (m[1] ?? "")
    .replace(/^async /, "")
    .replace(/^new /, "")
    .replace(/ \[as [^\]]*\]$/, "");
  if (!FUNCTION_NAME.test(fn)) fn = "<anonymous>";
  const frame = `${fn} ${name}:${m[3]}:${m[4]}`;
  return FRAME.test(frame) ? frame : EXTERNAL;
}

/**
 * The stack with the error's name and message cut off its start. A message can run over several lines, so it is cut
 * off whole: no word of it can pass for a frame.
 *
 * @param {unknown} error
 * @returns {string}
 */
function stackBelowMessage(error) {
  const e = /** @type {{ stack?: unknown, message?: unknown } | null | undefined} */ (error);
  const stack = e !== null && typeof e === "object" && typeof e.stack === "string" ? e.stack : "";
  const message = typeof e?.message === "string" ? e.message : "";
  if (!message) return stack;
  const at = stack.indexOf(message);
  return at >= 0 ? stack.slice(at + message.length) : stack;
}

/**
 * The stack as it is sent: at most MAX_FRAMES lines, a run of lines outside the plugin's files written once as
 * `<external>`.
 *
 * @param {unknown} error
 * @param {string | null} [root]
 * @returns {string[]}
 */
export function frameLines(error, root = PLUGIN_ROOT) {
  /** @type {string[]} */
  const out = [];
  for (const line of stackBelowMessage(error).split("\n")) {
    if (!/^\s*at /.test(line)) continue;
    const frame = frameOf(line, root);
    if (frame === EXTERNAL && out[out.length - 1] === EXTERNAL) continue;
    out.push(frame);
    if (out.length === MAX_FRAMES) break;
  }
  return out;
}

/**
 * 16 hex characters that name a fault: the error's name, the check's code and the top 3 of the plugin's own frames.
 * The top ones only, so one fault reached by two routes is one fault.
 *
 * @param {string} name
 * @param {readonly string[]} frames
 * @param {string | null} [code]
 * @returns {string}
 */
export function fingerprintOf(name, frames, code = null) {
  const own = frames.filter((f) => f !== EXTERNAL).slice(0, 3);
  return createHash("sha256")
    .update([name, code ?? "", ...own].join("\n"))
    .digest("hex")
    .slice(0, 16);
}
