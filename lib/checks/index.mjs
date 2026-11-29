// @ts-check
// The launch checks as a table, and the runner that walks it. A check runs when every check it needs is ready, and
// is listed as skipped when one is not.
import { skipped } from "../readiness/rows.mjs";
import { certificateChecksOn, liveEventsArrive, onWindows, proxyUsable } from "./environment.mjs";
import { gather } from "./facts.mjs";
import { foldersWritable } from "./folders.mjs";
import { ghSignedIn, noTokenVariable, oneAccount } from "./login.mjs";
import { ghInstalled, gitInstalled } from "./programs.mjs";
import { forkIsFound, hasWorkflows, inRepository, originOnGitHub } from "./repository.mjs";

/** @typedef {import("../readiness/rows.mjs").Row} Row */
/** @typedef {import("./facts.mjs").Check} Check */
/** @typedef {import("./facts.mjs").Facts} Facts */

/**
 * Every launch check, in the order they are listed to the user.
 *
 * @type {readonly Check[]}
 */
export const CHECKS = [
  ghInstalled,
  ghSignedIn,
  noTokenVariable,
  oneAccount,
  gitInstalled,
  inRepository,
  originOnGitHub,
  hasWorkflows,
  forkIsFound,
  proxyUsable,
  certificateChecksOn,
  foldersWritable,
  liveEventsArrive,
  onWindows,
];

/** @type {<T>(value: string | ((facts: Facts) => T), facts: Facts) => string | T} */
const said = (value, facts) => (typeof value === "function" ? value(facts) : value);

/**
 * One row per check that has one, in the table's order. A check whose need is not ready is skipped, and says which.
 *
 * @param {readonly Check[]} checks
 * @param {Facts} facts
 * @returns {Row[]}
 */
export function runChecks(checks, facts) {
  /** @type {Map<string, { check: Check, row: Row | null }>} */
  const done = new Map();
  /** @type {Row[]} */
  const rows = [];
  for (const check of checks) {
    const label = said(check.label, facts);
    const unmet = check.needs.find((id) => done.get(id)?.row?.state !== "ready");
    const row =
      unmet === undefined
        ? check.run(facts, label)
        : skipped(check.id, label, said(done.get(unmet)?.check.unmet ?? "", facts));
    done.set(check.id, { check, row });
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * The launch checks: local, with no network call. One row per check, in the order they are listed to the user.
 *
 * @param {import("./facts.mjs").LaunchOptions} [options]
 * @returns {Promise<Row[]>}
 */
export async function launchChecks(options = {}) {
  return runChecks(CHECKS, await gather(options));
}
