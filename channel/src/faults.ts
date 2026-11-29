/**
 * The channel's own consistency checks: places where its state can only be wrong if the channel's code is.
 *
 * A check that fails calls `internalError(code)`. The channel carries on, and the failure is reported to runners.io
 * as a fault of the plugin's own, by its code and the line of the check, never with any of the state
 * (lib/telemetry/). Until main.ts gives this module the process's sender, a failed check does nothing.
 */
import type { INTERNAL_CODES } from "../../lib/internal-codes.mjs";
import type { Telemetry } from "../../lib/telemetry/sender.mjs";

/** The checks the channel makes: every code that may be sent (INTERNAL_CODES) but the one a self-test sends. */
export type InternalCode = Exclude<(typeof INTERNAL_CODES)[number], "telemetry_self_test">;

let telemetry: Pick<Telemetry, "internalError"> | null = null;

/** The process's sender (main.ts), or null to stop reporting. */
export function setTelemetry(sender: Pick<Telemetry, "internalError"> | null): void {
  telemetry = sender;
}

/** One of the channel's own checks failed. Never throws and never waits. */
export function internalError(code: InternalCode): void {
  try {
    void telemetry?.internalError(code);
  } catch {
    // A check that cannot be reported is still only a check.
  }
}
