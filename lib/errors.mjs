// @ts-check

/** The name a MachineError carries, and the one the telemetry refuses. */
export const MACHINE_ERROR_NAME = "MachineError";

/**
 * A failure that is this machine's, its settings' or a proxy's: a setting the plugin refuses, a folder that is not
 * this user's own, a proxy that will not carry the request. The plugin throws it on purpose, so it is never the
 * plugin's own fault and is never reported to runners.io: the telemetry refuses the name.
 */
export class MachineError extends Error {
  /**
   * @param {string} message
   * @param {ErrorOptions} [options]
   */
  constructor(message, options) {
    super(message, options);
    this.name = MACHINE_ERROR_NAME;
  }
}

/**
 * The message of a caught value: its own `message` when it has one, else `fallback` or the value as text.
 *
 * @param {unknown} error
 * @param {string} [fallback]
 * @returns {string}
 */
export function errorMessage(error, fallback) {
  const message = /** @type {{ message?: unknown } | null | undefined} */ (error)?.message;
  return typeof message === "string" ? message : (fallback ?? String(error));
}
