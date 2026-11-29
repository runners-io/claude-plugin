/** The shape every part of the poller that keeps state has, so the loop can bound it and a test can measure it. */

/** A part of the poller that keeps state per watched pull request. */
export interface Part {
  /** Drops what the part keeps for every pull request whose key is not in `watched`. */
  forget(watched: ReadonlySet<string>): void;
  /** How many entries each of the part's maps holds, by the map's name. */
  size(): Record<string, number>;
}

/** A part that watches one thing beside a pull request's own runs: `tick` is one pass of it. */
export interface Watcher<Args extends readonly unknown[] = []> extends Part {
  tick(...args: Args): Promise<void>;
}
