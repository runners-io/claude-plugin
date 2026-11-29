/** The cadence's memory: when each watched pull request is next looked at, and what holds its all-done back. */
import type { Phase } from "../cadence.ts";
import type { Snapshot } from "../events/types.ts";
import type { Part } from "./part.ts";

/** When one watched PR is next looked at (ms), and what the cadence needs to know. */
export interface Look {
  next: number;
  quiet: number;
  phase: Phase;
  headSha: string;
  headSeenAt: number;
  runsReadAt: number;
}

/** The looks of one session. */
export interface Looks extends Part {
  /** Per watched PR: its look, absent until the PR's first. */
  readonly at: Map<string, Look>;
  /** Per PR: the head whose ci.run_all_done is held until the head has had its window (allDoneHoldMs). */
  readonly held: Map<string, string>;
  /** Per watched PR: until when it is looked at every pass, after the session's own push to its branch. */
  readonly fastUntil: Map<string, number>;
  /**
   * When a head's window to register workflows began, in ms: the oldest run's creation on it (GitHub's time), or this
   * session's first sight of the head if that is earlier. A session that subscribes mid-CI adds no wait of its own.
   */
  holdFrom(seenAt: number, snap: Snapshot): number;
  /** Makes a PR that has been looked at due at once. */
  lookNow(key: string): void;
  /** Whether the PR's head has had its window and no all-done is held for it: `last` is the state last kept. */
  settled(key: string, last: Snapshot): boolean;
}

function holdFrom(seenAt: number, snap: Snapshot): number {
  let from = seenAt;
  for (const r of snap.runs) {
    const created = Date.parse(r.createdAt ?? "");
    if (Number.isFinite(created) && created < from) from = created;
  }
  return from;
}

/** One session's looks, with none taken yet. */
export function createLooks(now: () => number, allDoneHoldMs: number): Looks {
  const at = new Map<string, Look>();
  const held = new Map<string, string>();
  const fastUntil = new Map<string, number>();
  return {
    at,
    held,
    fastUntil,
    holdFrom,
    lookNow: (key) => {
      const look = at.get(key);
      if (look) look.next = now();
    },
    settled: (key, last) => {
      const look = at.get(key);
      return (
        look !== undefined &&
        look.headSha === last.headSha &&
        now() - holdFrom(look.headSeenAt, last) >= allDoneHoldMs &&
        !held.has(key)
      );
    },
    forget: (watched) => {
      for (const map of [at, held]) for (const key of map.keys()) if (!watched.has(key)) map.delete(key);
    },
    size: () => ({ looks: at.size, fastUntil: fastUntil.size, held: held.size }),
  };
}
