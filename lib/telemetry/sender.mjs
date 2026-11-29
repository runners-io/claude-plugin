// @ts-check
// The claims and the send. What has been sent is kept as files that can be made only once, in the state folder's
// `telemetry/`: install-id, ping-<version>, gone-<version>, fault-<day>-<version>-<fingerprint> and slot-<day>-<n>.
// A message is claimed first and sent after, so two sessions started together send one between them, and a send
// that failed is not tried again. One POST, with a time limit and no retry.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { INTERNAL_CODES } from "../internal-codes.mjs";
import { stateRoot } from "../paths.mjs";
import { isOwnFolder } from "../private-fs.mjs";
import {
  answerWord,
  faultClaim,
  GONE_FOR_MS,
  goneClaim,
  MAX_REPORTS_PER_DAY,
  pingClaim,
  pingedVersion,
  routeRefusal,
  SEND_TIMEOUT_MS,
  slotClaim,
  staleClaim,
  telemetryEndpoint,
  utcDay,
} from "./policy.mjs";
import { errorReport, installPing, MAX_BODY_BYTES, UUID_V4, VERSION } from "./report.mjs";
import { denied, PLUGIN_ROOT } from "./scrub.mjs";

/** @typedef {import("./policy.mjs").Env} Env */
/** @typedef {import("./policy.mjs").Outcome} Outcome */

/**
 * The sender for one process. No method throws: each answers an Outcome.
 *
 * @typedef {object} Telemetry
 * @property {() => Promise<Outcome>} ping
 * @property {(error: unknown, options?: ReportOptions) => Promise<Outcome>} report
 * @property {(code: string) => Promise<Outcome>} internalError
 * @property {() => Promise<void>} settle
 */

/**
 * What one report may override: the part that failed, and a consistency check's code.
 *
 * @typedef {{ component?: string, code?: string | null }} ReportOptions
 */

/**
 * What createTelemetry takes. `timeoutMs` is in ms. The rest past `version` are the tests' seams.
 *
 * @typedef {object} TelemetryOptions
 * @property {string} component
 * @property {string | null} version
 * @property {Env} [env]
 * @property {typeof fetch} [fetch]
 * @property {() => number} [now]
 * @property {string | null} [root]
 * @property {string} [platform]
 * @property {string} [nodeVersion]
 * @property {number} [timeoutMs]
 */

/**
 * One process's settings, as every step of a send reads them.
 *
 * @typedef {object} Settings
 * @property {string} component
 * @property {string | null} version
 * @property {Env} env
 * @property {typeof fetch} send
 * @property {() => number} now
 * @property {string | null} root
 * @property {string} platform
 * @property {string} nodeVersion
 * @property {number} timeoutMs
 */

/** The largest file of the plugin's own telemetry state (an ID, a day's count) that is read. */
const MAX_STATE_FILE_BYTES = 256;

/**
 * The plugin's version as its manifest names it, or null. The channel passes its own constant instead.
 *
 * @param {string | null} [root]
 * @returns {string | null}
 */
export function manifestVersion(root = PLUGIN_ROOT) {
  try {
    if (root === null) return null;
    const v = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8")).version;
    return typeof v === "string" && VERSION.test(v) ? v : null;
  } catch {
    return null;
  }
}

// ---- what has been sent: files that can be made only once -----------------------------------------------------------

/**
 * The folder the claims are kept in, made if missing, or null when it is not this user's own folder to write in.
 *
 * @param {Env} env
 * @returns {string | null}
 */
function claimFolder(env) {
  const root = stateRoot(env);
  if (!root) return null;
  const dir = join(root, "telemetry");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return isOwnFolder(root) && isOwnFolder(dir) ? dir : null;
  } catch {
    return null;
  }
}

/**
 * Makes a file that must not exist yet: "made", "exists" (claimed by somebody first) or "failed" (cannot write).
 *
 * @param {string} dir
 * @param {string} name
 * @param {string} [text]
 * @returns {"made" | "exists" | "failed"}
 */
function claim(dir, name, text = "") {
  let fd;
  try {
    fd = openSync(join(dir, name), "wx", 0o600);
    if (text) writeFileSync(fd, text);
    return "made";
  } catch (e) {
    return /** @type {{ code?: unknown } | null | undefined} */ (e)?.code === "EEXIST" ? "exists" : "failed";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The names in a folder, or none when it cannot be read.
 *
 * @param {string} dir
 * @returns {string[]}
 */
const names = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/**
 * A small file of this user's own as text, or null: never through a symlink.
 *
 * @param {string} dir
 * @param {string} name
 * @returns {string | null}
 */
function readOwn(dir, name) {
  try {
    const st = lstatSync(join(dir, name));
    if (!st.isFile() || st.size > MAX_STATE_FILE_BYTES || (process.getuid !== undefined && st.uid !== process.getuid()))
      return null;
    return readFileSync(join(dir, name), "utf8").trim();
  } catch {
    return null;
  }
}

/**
 * This install's random id: made once and kept. null when it cannot be kept, and then nothing is sent.
 *
 * @param {string} dir
 * @returns {string | null}
 */
function installId(dir) {
  const have = readOwn(dir, "install-id");
  if (have !== null && UUID_V4.test(have)) return have;
  if (have !== null) rmSync(join(dir, "install-id"), { force: true });
  const made = claim(dir, "install-id", randomUUID());
  if (made === "failed") return null;
  const now = readOwn(dir, "install-id");
  return now !== null && UUID_V4.test(now) ? now : null;
}

/** A state folder younger than this (ms) is a new install's own: its files were made by this launch. */
const NEW_INSTALL_WINDOW_MS = 10 * 60_000;

/**
 * Whether the plugin was on this machine before it sent anything: its state folder, or a file in it, is older than a
 * launch could have made it. Such a first ping says `update`, not `install`. Ages only; no file is read.
 *
 * @param {string} root
 * @param {number} nowMs
 * @returns {boolean}
 */
function installedBefore(root, nowMs) {
  const ages = [];
  try {
    const st = statSync(root);
    if (st.birthtimeMs > 0) ages.push(st.birthtimeMs);
  } catch {
    // A folder that cannot be read adds no age.
  }
  for (const n of names(root)) {
    if (n === "telemetry") continue;
    try {
      ages.push(statSync(join(root, n)).mtimeMs);
    } catch {
      // A file that went away since it was listed adds no age.
    }
  }
  return ages.some((at) => nowMs - at > NEW_INSTALL_WINDOW_MS);
}

/**
 * The files of the versions pinged before, newest first: the newest is the version this one replaced.
 *
 * @param {string} dir
 * @param {string[]} listed
 * @returns {{ name: string, at: number }[]}
 */
function earlierPings(dir, listed) {
  return listed
    .filter((n) => pingedVersion(n) !== null)
    .map((n) => {
      try {
        return { name: n, at: statSync(join(dir, n)).mtimeMs };
      } catch {
        return { name: n, at: 0 };
      }
    })
    .sort((a, b) => b.at - a.at);
}

/**
 * Claims today's report of one fault: null when it may be sent, else the word for why not. Once per fault per version
 * per day, and at most MAX_REPORTS_PER_DAY a day from this install, whatever failed.
 *
 * @param {string} dir
 * @param {string} day
 * @param {string} version
 * @param {string} fingerprint
 * @returns {Outcome | null}
 */
function claimReport(dir, day, version, fingerprint) {
  // Yesterday's claims are of no more use.
  for (const n of names(dir)) if (staleClaim(n, day)) rmSync(join(dir, n), { force: true });
  const fault = claim(dir, faultClaim(day, version, fingerprint));
  if (fault !== "made") return fault === "exists" ? "duplicate" : "no_state";
  /** @type {ReturnType<typeof claim>} */
  let slot = "exists";
  for (let n = 1; n <= MAX_REPORTS_PER_DAY && slot === "exists"; n++) slot = claim(dir, slotClaim(day, n));
  if (slot === "made") return null;
  return slot === "exists" ? "capped" : "no_state";
}

/**
 * Writes that the endpoint told this version to stop, and until when.
 *
 * @param {string} dir
 * @param {string} version
 * @param {() => number} now
 */
function markGone(dir, version, now) {
  rmSync(join(dir, goneClaim(version)), { force: true });
  claim(dir, goneClaim(version), String(now() + GONE_FOR_MS));
}

// ---- sending --------------------------------------------------------------------------------------------------------

/**
 * One POST, once. The answer's status, or null when none came in time. Never throws.
 *
 * @param {string} endpoint
 * @param {object} message
 * @param {typeof fetch} send
 * @param {number} timeoutMs
 * @returns {Promise<number | null>}
 */
async function post(endpoint, message, send, timeoutMs) {
  const body = JSON.stringify(message);
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return null;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  try {
    const answer = await send(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: stop.signal,
      // A redirect is never followed: a message goes to the address above or nowhere.
      redirect: "error",
    });
    try {
      await answer.body?.cancel();
    } catch {
      // Only the status is read; a body that cannot be cancelled is left to the runtime.
    }
    return answer.status;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where to send, where the claims are and the version to send as, or the word for why nothing is sent.
 *
 * @param {Settings} s
 * @returns {Outcome | { endpoint: string, dir: string, version: string }}
 */
function ready(s) {
  const endpoint = telemetryEndpoint(s.env);
  if (!endpoint) return "off";
  if (!VERSION.test(String(s.version)) || typeof s.send !== "function") return "off";
  const version = String(s.version);
  // The route is refused: no message is sent, and nothing is claimed, so the ping still goes once the proxy is one
  // that can be used.
  if (routeRefusal(s.env, endpoint)) return "blocked";
  const dir = claimFolder(s.env);
  if (!dir) return "no_state";
  const until = Number(readOwn(dir, goneClaim(version)));
  if (Number.isFinite(until) && until > s.now()) return "gone";
  if (until) rmSync(join(dir, goneClaim(version)), { force: true });
  return { endpoint, dir, version };
}

/**
 * The install ping, when this version has not sent one.
 *
 * @param {Settings} s
 * @returns {Promise<Outcome>}
 */
async function sendPing(s) {
  const at = ready(s);
  if (typeof at === "string") return at;
  const { endpoint, dir, version } = at;
  const mine = pingClaim(version);
  const before = names(dir);
  if (before.includes(mine)) return "already";
  const id = installId(dir);
  if (!id) return "no_state";
  const earlier = earlierPings(dir, before);
  const hadState = installedBefore(dirname(dir), s.now());
  const message = installPing({
    installId: id,
    version,
    previousVersion: earlier[0]?.name.slice(5) ?? null,
    updated: hadState,
    platform: s.platform,
    nodeVersion: s.nodeVersion,
  });
  if (!message) return "off";
  const made = claim(dir, mine);
  if (made !== "made") return made === "exists" ? "already" : "no_state";
  const status = await post(endpoint, message, s.send, s.timeoutMs);
  // Sent once, whatever came of it: a ping that was refused, lost or told to stop is not sent again for this
  // version. "It tells us once" is a promise of the privacy policy, and a second try would break it.
  for (const e of earlier) rmSync(join(dir, e.name), { force: true });
  if (status === 410) markGone(dir, version, s.now);
  return answerWord(status);
}

/**
 * A report of one fault, when it is the plugin's own and today's limits leave room for it.
 *
 * @param {Settings} s
 * @param {unknown} error
 * @param {ReportOptions} [options]
 * @returns {Promise<Outcome>}
 */
async function sendReport(s, error, { component = s.component, code = null } = {}) {
  try {
    // The deny-list first: a failure that is not the plugin's own touches no file and uses up no report.
    if (denied(error)) return "denied";
    const at = ready(s);
    if (typeof at === "string") return at;
    const { endpoint, dir, version } = at;
    const id = installId(dir);
    if (!id) return "no_state";
    const message = errorReport(error, {
      installId: id,
      version,
      component,
      code,
      root: s.root,
      platform: s.platform,
      nodeVersion: s.nodeVersion,
    });
    if (!message) return "denied";
    const refused = claimReport(dir, utcDay(s.now()), version, message.fingerprint);
    if (refused) return refused;
    const status = await post(endpoint, message, s.send, s.timeoutMs);
    if (status === 410) markGone(dir, version, s.now);
    return answerWord(status);
  } catch {
    // Reporting a fault must never be one.
    return "failed";
  }
}

/** The sends one process has started and not yet seen end. */
function createTracker() {
  /** @type {Set<Promise<Outcome>>} */
  const pending = new Set();
  return {
    /**
     * @param {Promise<Outcome>} promise
     * @returns {Promise<Outcome>}
     */
    track(promise) {
      pending.add(promise);
      promise
        .finally(() => pending.delete(promise))
        .catch(() => {
          // The caller handles the rejection; this copy only tracks when the promise settles.
        });
      return promise;
    },
    /** Resolves when every send that was started has ended. */
    settle: () => Promise.allSettled([...pending]).then(() => undefined),
  };
}

/**
 * The plugin's sender for one process. `component` names the part that is running (channel, hook:session-start);
 * `version` is the plugin's; `fetch` is how a request is made (the channel passes the one that goes through a company
 * proxy). Every method answers a word saying what happened and never throws: "sent", or why nothing was sent.
 *
 * @param {TelemetryOptions} options
 * @returns {Telemetry}
 */
export function createTelemetry(
  {
    component,
    version,
    env = process.env,
    fetch: send = globalThis.fetch,
    now = Date.now,
    root = PLUGIN_ROOT,
    platform = process.platform,
    nodeVersion = process.versions.node,
    timeoutMs = SEND_TIMEOUT_MS,
    // Called with nothing, it is a sender that sends nothing: every method answers "off".
  } = /** @type {TelemetryOptions} */ ({}),
) {
  /** @type {Settings} */
  const settings = { component, version, env, send, now, root, platform, nodeVersion, timeoutMs };
  const { track, settle } = createTracker();

  /**
   * @param {string} code
   * @returns {Promise<Outcome>}
   */
  function internalError(code) {
    if (!(/** @type {readonly string[]} */ (INTERNAL_CODES).includes(code))) return Promise.resolve("denied");
    const error = new Error(code);
    error.name = "InternalError";
    // The stack starts at the check that failed, not in here.
    Error.captureStackTrace?.(error, internalError);
    return track(sendReport(settings, error, { code }));
  }

  return {
    /** The install ping, when this version has not sent one. */
    ping: () => track(sendPing(settings).catch(() => "failed")),
    /** A fault of the plugin's own. `component` overrides the process's (tool:ci_status); `code` is internalError's. */
    report: (error, options) => track(sendReport(settings, error, options)),
    /** One of the plugin's own consistency checks failed. Only the codes in INTERNAL_CODES are sent. */
    internalError,
    /** Resolves when every send that was started has ended: at most the 2-second limit away. */
    settle,
  };
}

/**
 * Runs a hook's main function. A failure nothing caught is reported as the plugin's own fault, unless the deny-list
 * says it is not. The send gets its time limit, then the hook ends with status 0: a hook never fails the session.
 *
 * @param {string} component
 * @param {(telemetry: Telemetry) => Promise<void> | void} main
 * @param {object} [options]
 * @param {string | null} [options.version]
 * @param {Env} [options.env]
 * @param {(code: number) => void} [options.exit]
 * @param {typeof fetch} [options.fetch]
 * @param {string | null} [options.root]
 * @returns {Promise<void>}
 */
export async function runHook(
  component,
  main,
  {
    version = manifestVersion(),
    env = process.env,
    exit = (code) => process.exit(code),
    fetch: send = globalThis.fetch,
    root = PLUGIN_ROOT,
  } = {},
) {
  const telemetry = createTelemetry({ component, version, env, fetch: send, root });
  let failed = false;
  /** @param {unknown} error */
  const fault = (error) => {
    if (failed) return;
    failed = true;
    telemetry.report(error).finally(() => exit(0));
  };
  process.on("uncaughtException", fault);
  process.on("unhandledRejection", fault);
  try {
    await main(telemetry);
  } catch (error) {
    fault(error);
    return;
  }
  if (failed) return;
  await telemetry.settle();
  exit(0);
}
