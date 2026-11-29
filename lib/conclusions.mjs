// @ts-check

/** The conclusions of a workflow run or a job that mean it failed. A cancelled one did not fail. */
export const FAILED_CONCLUSIONS = Object.freeze(/** @type {const} */ (["failure", "timed_out", "startup_failure"]));

/**
 * Whether a run's or a job's conclusion is a failure.
 *
 * @param {unknown} conclusion
 * @returns {boolean}
 */
export function isFailedConclusion(conclusion) {
  return /** @type {readonly unknown[]} */ (FAILED_CONCLUSIONS).includes(conclusion);
}
