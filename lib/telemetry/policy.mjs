// @ts-check
// Whether anything may be sent, where to, and how often. The switch reads the plugin's `telemetry` setting and the
// environment's opt-outs, the route refuses a proxy the plugin cannot use, and the limits are constants and pure
// decisions: once per version for a ping, once per fault per version per day and MAX_REPORTS_PER_DAY for a report,
// and nothing for GONE_FOR_MS after the endpoint answers 410 Gone. No file is read or written here.
import { nodeProxiesItself, proxyFor, sendRefusal } from "../proxy.mjs";
import { VERSION } from "./report.mjs";

/** @typedef {Record<string, string | undefined>} Env */

/**
 * Whether the plugin may send. `why` names a variable, never a value.
 *
 * @typedef {{ readonly on: true } | { readonly on: false, readonly why: string }} TelemetrySwitch
 */

/**
 * What a send came to: "sent", or the word for why nothing was sent or counted.
 *
 * @typedef {"sent" | "off" | "blocked" | "no_state" | "gone" | "already" | "denied" | "duplicate" | "capped" |
 *   "limited" | "failed"} Outcome
 */

/** The one address a message is sent to. */
export const TELEMETRY_URL = "https://www.runners.io/api/plugin/telemetry";
/** The plugin's own tests only: a listener on 127.0.0.1 to send to in place of TELEMETRY_URL. */
export const TEST_URL_ENV = "RUNNERS_IO_TEST_TELEMETRY_URL";
/** How long one send may take, in ms. */
export const SEND_TIMEOUT_MS = 2000;
/** Reports of the plugin's own faults one install sends in a UTC day, at most. */
export const MAX_REPORTS_PER_DAY = 5;
/** After the endpoint answers 410 Gone, this version sends nothing for this long, in ms. */
export const GONE_FOR_MS = 7 * 24 * 60 * 60_000;

// ---- whether anything is sent at all --------------------------------------------------------------------------------

/** @param {unknown} value */
const truthy = (value) => {
  const v = String(value ?? "")
    .trim()
    .toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "no" && v !== "off";
};

/**
 * The variable the plugin's own `telemetry` setting reaches a hook and the channel in. Only the word `off` turns it
 * off: an unset variable or an unreplaced manifest reference is the default, on.
 */
export const SETTING_ENV = "CLAUDE_PLUGIN_OPTION_TELEMETRY";

/**
 * Whether the plugin may send, and when not, which setting says so: { on: true } or { on: false, why }. `why` names a
 * variable and never a value that could be private.
 *
 * @param {Env} [env]
 * @returns {TelemetrySwitch}
 */
export function telemetrySwitch(env = process.env) {
  const own = String(env.RUNNERS_IO_TELEMETRY ?? "")
    .trim()
    .toLowerCase();
  if (own === "off" || own === "0" || own === "false" || own === "no")
    return { on: false, why: "RUNNERS_IO_TELEMETRY=off" };
  if (truthy(env.DO_NOT_TRACK)) return { on: false, why: "DO_NOT_TRACK is set" };
  if (truthy(env.DISABLE_TELEMETRY)) return { on: false, why: "DISABLE_TELEMETRY is set" };
  if (truthy(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC))
    return { on: false, why: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set" };
  if (
    String(env[SETTING_ENV] ?? "")
      .trim()
      .toLowerCase() === "off"
  )
    return { on: false, why: `the plugin's telemetry setting is off (${SETTING_ENV}=off)` };
  const test = env[TEST_URL_ENV];
  if (test !== undefined && test !== "") {
    return testEndpoint(test) ? { on: true } : { on: false, why: `${TEST_URL_ENV} is not a listener on 127.0.0.1` };
  }
  if (env.NODE_TEST_CONTEXT || env.RUNNERS_IO_TEST_FAKE_GITHUB === "1")
    return { on: false, why: "the plugin's own tests are running" };
  return { on: true };
}

// ---- where a message goes -------------------------------------------------------------------------------------------

/**
 * A test listener's address as it is used, or null: plain http, on 127.0.0.1 and nowhere else, with no login in it.
 *
 * @param {string} raw
 * @returns {string | null}
 */
function testEndpoint(raw) {
  try {
    const url = new URL(String(raw));
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Where a message goes: TELEMETRY_URL, the tests' own listener, or null when nothing may be sent.
 *
 * @param {Env} [env]
 * @returns {string | null}
 */
export function telemetryEndpoint(env = process.env) {
  if (!telemetrySwitch(env).on) return null;
  const test = env[TEST_URL_ENV];
  return test !== undefined && test !== "" ? testEndpoint(test) : TELEMETRY_URL;
}

/**
 * Whether a message to TELEMETRY_URL has to go through a company proxy that Node's own fetch does not use. A hook
 * cannot open that tunnel (the channel can: channel/src/proxy.ts), so there the channel sends the install ping.
 *
 * @param {Env} [env]
 * @returns {boolean}
 */
export function needsTunnel(env = process.env) {
  return proxyFor(env, TELEMETRY_URL).kind === "proxy" && !nodeProxiesItself(env);
}

/**
 * Why nothing may be sent to `endpoint`, or null: a proxy is named that the plugin cannot use (proxy.mjs
 * sendRefusal), and a message sent straight out would go around it.
 *
 * @param {Env} env
 * @param {string} endpoint
 * @returns {import("../proxy.mjs").Refusal | null}
 */
export function routeRefusal(env, endpoint) {
  return sendRefusal(env, endpoint, { login: false });
}

/**
 * One line for `status` and the doctor skill: on, or off and which setting turned it off. Never the install id.
 *
 * @param {Env} [env]
 * @returns {string}
 */
export function telemetryLine(env = process.env) {
  const s = telemetrySwitch(env);
  // On, but the route is refused: the variable is named, never its value.
  const endpoint = s.on ? telemetryEndpoint(env) : null;
  const refused = endpoint ? routeRefusal(env, endpoint) : null;
  if (refused && refused.why === "proxy_unusable")
    return `telemetry: on, but nothing is sent while ${refused.variable} names a proxy the plugin cannot use`;
  return s.on
    ? "telemetry: on (an install ping and reports of the plugin's own faults; the plugin's telemetry setting, or RUNNERS_IO_TELEMETRY=off, turns it off)"
    : `telemetry: off (${s.why}): nothing is sent to runners.io`;
}

// ---- how often: the names of the once-only files, and what an answer means ------------------------------------------

/**
 * The UTC day of a time in ms, as YYYY-MM-DD.
 *
 * @param {number} ms
 * @returns {string}
 */
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * The file that says this version has pinged: one ping per version.
 *
 * @param {string} version
 * @returns {string}
 */
export const pingClaim = (version) => `ping-${version}`;

/**
 * The version a ping's file names, or null when the file is not one.
 *
 * @param {string} name
 * @returns {string | null}
 */
export const pingedVersion = (name) => (name.startsWith("ping-") && VERSION.test(name.slice(5)) ? name.slice(5) : null);

/**
 * The file that holds the time until which this version sends nothing, after a 410 Gone.
 *
 * @param {string} version
 * @returns {string}
 */
export const goneClaim = (version) => `gone-${version}`;

/**
 * The file that says a fault was reported: once per fault per version per day.
 *
 * @param {string} day
 * @param {string} version
 * @param {string} fingerprint
 * @returns {string}
 */
export const faultClaim = (day, version, fingerprint) => `fault-${day}-${version}-${fingerprint}`;

/**
 * The file for the day's nth report, n from 1 to MAX_REPORTS_PER_DAY.
 *
 * @param {string} day
 * @param {number} n
 * @returns {string}
 */
export const slotClaim = (day, n) => `slot-${day}-${n}`;

/**
 * Whether a file is a report's claim from a day other than `day`, so of no more use.
 *
 * @param {string} name
 * @param {string} day
 * @returns {boolean}
 */
export function staleClaim(name, day) {
  return (
    (name.startsWith("fault-") || name.startsWith("slot-")) &&
    !name.startsWith(`fault-${day}-`) &&
    !name.startsWith(`slot-${day}-`)
  );
}

/**
 * The word for the endpoint's answer: no answer in time, told to stop, told to slow down, or taken.
 *
 * @param {number | null} status
 * @returns {Outcome}
 */
export function answerWord(status) {
  if (status === null) return "failed";
  if (status === 410) return "gone";
  return status === 429 ? "limited" : "sent";
}
