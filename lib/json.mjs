// @ts-check
// Reading JSON that somebody else wrote: every value is unknown until it is narrowed here.

/** @typedef {Record<string, unknown>} Json */

/**
 * The value when it is a plain object, else an empty one, so a field can be read without a check at every step.
 *
 * @param {unknown} value
 * @returns {Json}
 */
export function obj(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? /** @type {Json} */ (value) : {};
}

/**
 * The value when it is text, else the empty string.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function str(value) {
  return typeof value === "string" ? value : "";
}

/**
 * The value when it is text, else null: for a field whose absence must be told apart from an empty one.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
export function strOrNull(value) {
  return typeof value === "string" ? value : null;
}
