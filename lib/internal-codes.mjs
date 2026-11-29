// @ts-check

/** The plugin's own consistency checks: the only codes a report of a failed check may carry. */
export const INTERNAL_CODES = Object.freeze(
  /** @type {const} */ ([
    // A subscribe that found room left the session watching more pull requests than it may.
    "watch_cap_exceeded",
    // A scope worked out that it leaves out fewer than no pull requests, or holds more than the session may.
    "scope_holdings_negative",
    "scope_holdings_over_cap",
    // `runners-io-channel telemetry-test`: a report made on purpose, to see one arrive.
    "telemetry_self_test",
  ]),
);
