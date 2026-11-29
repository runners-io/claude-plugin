// @ts-check
// What a message holds. Each of the two is built from a fixed list of fields, each field is checked against a pattern,
// and a message that does not fit, or is over MAX_BODY_BYTES, is not made at all.
//
// Both hold: kind, install_id (a random UUID made on this machine), version, os, node_major. A ping adds
// previous_version. A report adds component, error_name, fingerprint, frames and a check's code, and everything it
// says about the failure comes from scrub.mjs.
import {
  denied,
  deniedCode,
  deniedName,
  EXTERNAL,
  errorName,
  fingerprintOf,
  frameLines,
  PLUGIN_ROOT,
} from "./scrub.mjs";

/** The largest message that is sent, in bytes. */
export const MAX_BODY_BYTES = 1024;

/** A version as the plugin's manifest names one: three numbers and nothing after them. */
export const VERSION = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/;
/** An install id: a random (version 4) UUID in lower case. */
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COMPONENT = /^[a-z][a-z0-9-]{0,23}(:[a-z][a-z0-9_-]{0,39})?$/;
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
/** Node's process.platform values the endpoint counts. On any other the plugin sends nothing. */
const PLATFORMS = ["darwin", "linux", "win32", "freebsd", "openbsd", "netbsd", "sunos", "aix", "android"];

/**
 * The install ping's fields, and no others.
 *
 * @typedef {object} InstallPing
 * @property {"install" | "update"} kind
 * @property {string} install_id
 * @property {string} version
 * @property {string} [previous_version]
 * @property {string} os
 * @property {number} node_major
 */

/**
 * The fault report's fields, and no others. It never holds the error's message or a path.
 *
 * @typedef {object} ErrorReport
 * @property {"error"} kind
 * @property {string} install_id
 * @property {string} version
 * @property {string} os
 * @property {number} node_major
 * @property {string} component
 * @property {string} error_name
 * @property {string} fingerprint
 * @property {string[]} frames
 * @property {string} [code]
 */

/**
 * @param {string} platform
 * @returns {string | null}
 */
const platformOf = (platform) => (PLATFORMS.includes(platform) ? platform : null);

/**
 * @param {string} version
 * @returns {number | null}
 */
function nodeMajorOf(version) {
  const major = Number(String(version).split(".")[0]);
  return Number.isInteger(major) && major >= 18 && major <= 99 ? major : null;
}

/** @param {unknown} body */
const bytesOf = (body) => Buffer.byteLength(JSON.stringify(body));

/**
 * The install ping's fields, and no others. null when a field would not be one the endpoint takes.
 *
 * @param {object} fields
 * @param {string} fields.installId
 * @param {string} fields.version
 * @param {string | null} [fields.previousVersion]
 * @param {boolean} [fields.updated]
 * @param {string} [fields.platform]
 * @param {string} [fields.nodeVersion]
 * @returns {InstallPing | null}
 */
export function installPing({
  installId,
  version,
  previousVersion = null,
  updated = false,
  platform = process.platform,
  nodeVersion = process.versions.node,
}) {
  const os = platformOf(platform);
  const nodeMajor = nodeMajorOf(nodeVersion);
  if (!UUID_V4.test(String(installId)) || !VERSION.test(String(version)) || !os || nodeMajor === null) return null;
  const previous =
    typeof previousVersion === "string" && VERSION.test(previousVersion) && previousVersion !== version
      ? previousVersion
      : null;
  return {
    kind: updated || previous ? "update" : "install",
    install_id: installId,
    version,
    ...(previous ? { previous_version: previous } : {}),
    os,
    node_major: nodeMajor,
  };
}

/**
 * The fault report's fields, and no others, or null when the failure is not one to send: it is on the deny-list, its
 * stack never passes through the plugin's own files, or a field would not be one the endpoint takes.
 *
 * @param {unknown} error
 * @param {object} fields
 * @param {string} fields.installId
 * @param {string} fields.version
 * @param {string} fields.component
 * @param {string | null} [fields.code]
 * @param {string | null} [fields.root]
 * @param {string} [fields.platform]
 * @param {string} [fields.nodeVersion]
 * @returns {ErrorReport | null}
 */
export function errorReport(
  error,
  {
    installId,
    version,
    component,
    code = null,
    root = PLUGIN_ROOT,
    platform = process.platform,
    nodeVersion = process.versions.node,
  },
) {
  if (denied(error)) return null;
  if (code !== null && (!CODE.test(String(code)) || deniedCode(code))) return null;
  const os = platformOf(platform);
  const nodeMajor = nodeMajorOf(nodeVersion);
  if (
    !UUID_V4.test(String(installId)) ||
    !VERSION.test(String(version)) ||
    !COMPONENT.test(String(component)) ||
    !os ||
    nodeMajor === null
  )
    return null;
  const frames = frameLines(error, root);
  const name = errorName(error);
  if (deniedName(name)) return null;
  /** @type {ErrorReport} */
  const report = {
    kind: "error",
    install_id: installId,
    version,
    os,
    node_major: nodeMajor,
    component,
    error_name: name,
    fingerprint: fingerprintOf(name, frames, code),
    frames,
    ...(code !== null ? { code } : {}),
  };
  // Under the size limit whatever the stack holds: the deepest lines go first. A stack with no line of the plugin's
  // own, before or after that, does not say the fault is the plugin's, and is not sent.
  while (bytesOf(report) > MAX_BODY_BYTES && report.frames.length > 1) report.frames = report.frames.slice(0, -1);
  if (bytesOf(report) > MAX_BODY_BYTES || !report.frames.some((f) => f !== EXTERNAL)) return null;
  return report;
}
