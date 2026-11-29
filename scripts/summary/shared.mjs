// What the summary's modules share: the "could not evaluate" outcome and how two times are compared.

/** The check could not be made: the command line prints the reason and exits 2, which is never an all-clear. */
export class CouldNotEvaluate extends Error {}

/** A time, from GitHub (whole seconds) or a log record (milliseconds): never compare the two as strings. */
export const ms = (t) => Date.parse(t);

/**
 * Whether a change at `t` came after the first look of a watch that began at `from`. GitHub dates in whole seconds, so
 * a change it dates at or before the second the watch began may have been in that look, the baseline.
 */
export const afterStart = (t, from) => ms(t) >= Math.floor(ms(from) / 1000) * 1000 + 1000;

/** Inside a watch from `from` to `to`, by time. */
export const within = (t, from, to) => afterStart(t, from) && ms(t) <= ms(to);
