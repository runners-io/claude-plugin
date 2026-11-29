// @ts-check
// A check answers with a row: ready, not_ready (its effect, one sentence for the user, and a fix Claude offers and asks
// before applying), unknown or skipped. `blocks` means the plugin cannot read CI at all, `degrades` that part of it
// works, `info` that there is nothing to fix.

/** @typedef {"blocks" | "degrades" | "info"} Effect */
/** @typedef {"ready" | "not_ready" | "unknown" | "skipped"} RowState */
/**
 * One check's answer. `once`: said once per project. `tokenVar` and `folders` name what the row is about.
 *
 * @typedef {object} Row
 * @property {string} id
 * @property {string} label
 * @property {RowState} state
 * @property {Effect} [effect]
 * @property {string} [line]
 * @property {string} [fix]
 * @property {string} [why]
 * @property {boolean} [once]
 * @property {string} [tokenVar]
 * @property {string[]} [folders]
 */

/** @type {Record<Effect, number>} */
const RANK = { blocks: 0, degrades: 1, info: 2 };

/** The label of the fork check, which a launch check and GitHub's own answer both give. */
export const FORK_LABEL = "a fork's pull request on the repository it was forked from is found";

/**
 * A check that found nothing wrong.
 *
 * @param {string} id
 * @param {string} label
 * @returns {Row}
 */
export const ready = (id, label) => ({ id, label, state: "ready" });

/**
 * A check that was not run, and why.
 *
 * @param {string} id
 * @param {string} label
 * @param {string} why
 * @returns {Row}
 */
export const skipped = (id, label, why) => ({ id, label, state: "skipped", why });

/**
 * A check that could not tell, and why.
 *
 * @param {string} id
 * @param {string} label
 * @param {string} why
 * @returns {Row}
 */
export const unknown = (id, label, why) => ({ id, label, state: "unknown", why });

/**
 * A check that found something: its effect, the user's one sentence, and the fix Claude offers.
 *
 * @param {string} id
 * @param {string} label
 * @param {Effect} effect
 * @param {string} line
 * @param {string} fix
 * @param {Partial<Row>} [more]
 * @returns {Row}
 */
export const found = (id, label, effect, line, fix, more = {}) => ({
  id,
  label,
  state: "not_ready",
  effect,
  line,
  fix,
  ...more,
});

/**
 * One row per check id: a recorded answer adds to a launch check, never repeats it. A not_ready row wins over any
 * other, and of two not_ready rows the one that is not once-only (GitHub refused something) over the one that is. Of
 * two ready rows, the one that says why is kept: it is the one with something to tell.
 *
 * @param {...readonly Row[]} lists
 * @returns {Row[]}
 */
export function mergeRows(...lists) {
  const out = new Map();
  for (const row of lists.flat()) {
    const was = out.get(row.id);
    const stronger =
      was && row.state === "not_ready" && (was.state !== "not_ready" || (was.once === true && row.once !== true));
    const saysWhy =
      was && row.state === "ready" && was.state === "ready" && row.why !== undefined && was.why === undefined;
    if (!was || stronger) out.set(row.id, row);
    // In the first row's place, so the table keeps its order.
    else if (saysWhy) out.set(row.id, row);
  }
  return [...out.values()];
}

/**
 * The rows that need saying, the most serious first.
 *
 * @param {readonly Row[]} rows
 * @returns {Row[]}
 */
export function findings(rows) {
  return rows
    .filter((r) => r.state === "not_ready")
    .sort((a, b) => RANK[/** @type {Effect} */ (a.effect)] - RANK[/** @type {Effect} */ (b.effect)]);
}
