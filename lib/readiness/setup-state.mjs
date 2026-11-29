// @ts-check
// What a launch has said, and what the user declined: check ids and times only, each project filed under its key.
import { stateRoot } from "../paths.mjs";
import { isKey, readJson, writeJson } from "./store.mjs";

/** @typedef {import("../paths.mjs").Env} Env */
/** @typedef {Record<string, number>} Times */
/** @typedef {{ declined: Times, said: Record<string, Times> }} SetupState */

/** `1` turns the offers off: nothing is offered, and only a blocker's one-line notice is still shown. */
export const OPT_OUT = "RUNNERS_IO_NO_SETUP_CHECKS";
/** After the user says no to a fix, it is not offered again for this long, in ms. */
export const DECLINE_FOR_MS = 7 * 24 * 60 * 60_000;

const SETUP_FILE = "setup-checks.json";
const CHECK_ID = /^[a-z][a-z_]{1,40}$/;
const MAX_SAID_PROJECTS = 200;

/**
 * The check ids of a raw object that have a time, and nothing else.
 *
 * @param {unknown} raw
 * @returns {Times}
 */
function times(raw) {
  /** @type {Times} */
  const out = {};
  for (const [id, at] of Object.entries(raw && typeof raw === "object" ? raw : {}))
    if (CHECK_ID.test(id) && typeof at === "number" && Number.isFinite(at)) out[id] = at;
  return out;
}

/**
 * `declined`: check id to when the user said no. `said`: per project key, check id to when it was said.
 *
 * @param {Env} [env]
 * @returns {SetupState}
 */
export function readSetupState(env = process.env) {
  const raw = readJson(stateRoot(env), SETUP_FILE);
  /** @type {Record<string, Times>} */
  const said = {};
  for (const [key, value] of Object.entries(raw?.said && typeof raw.said === "object" ? raw.said : {}))
    if (isKey(key)) said[key] = times(value);
  return { declined: times(raw?.declined), said };
}

/**
 * Writes the state, keeping the projects something was said in most lately. false: not written.
 *
 * @param {Env} env
 * @param {SetupState} state
 * @returns {boolean}
 */
function writeSetupState(env, state) {
  const said = Object.entries(state.said)
    .sort((a, b) => Math.max(0, ...Object.values(b[1])) - Math.max(0, ...Object.values(a[1])))
    .slice(0, MAX_SAID_PROJECTS);
  return writeJson(stateRoot(env), SETUP_FILE, { v: 1, declined: state.declined, said: Object.fromEntries(said) });
}

/**
 * Records the user's no to these checks' fixes (the time only). false: nothing valid, or not written.
 *
 * @param {Env} [env]
 * @param {readonly string[]} [ids]
 * @param {number} [now]
 * @returns {boolean}
 */
export function recordDecline(env = process.env, ids = [], now = Date.now()) {
  const valid = ids.filter((id) => CHECK_ID.test(id));
  if (!valid.length) return false;
  const state = readSetupState(env);
  for (const id of valid) state.declined[id] = now;
  return writeSetupState(env, state);
}

/**
 * Records that these once-only items were said in this project.
 *
 * @param {Env} env
 * @param {string} project
 * @param {readonly string[]} ids
 * @param {number} [now]
 * @returns {boolean}
 */
export function markSaid(env, project, ids, now = Date.now()) {
  if (!isKey(project) || !ids.length) return false;
  const state = readSetupState(env);
  state.said[project] = {
    ...(state.said[project] ?? {}),
    ...Object.fromEntries(ids.filter((id) => CHECK_ID.test(id)).map((id) => [id, now])),
  };
  return writeSetupState(env, state);
}
