/**
 * GitHub's own time for a change, by what the change is about. The event log measures an event's latency from it. A
 * change that carries its own time (`at`) uses that first (poller/outbox.ts `githubTime`).
 */
import type { ChangeDetails } from "./types.ts";

/** One way of reading a change's time, or undefined when GitHub gives none. */
export type TimeOf = (c: ChangeDetails) => string | undefined;

/** When the run last changed: its end, for a finished run. */
export const runUpdated: TimeOf = (c) => c.run?.updatedAt;

/** When the run started. */
export const runStarted: TimeOf = (c) => c.run?.startedAt;

/** The latest change of any run on the head: when the last workflow finished. */
export const lastRunUpdated: TimeOf = (c) =>
  c.snapshot.runs
    .map((r) => r.updatedAt ?? "")
    .sort()
    .at(-1) || undefined;

/** When the pull request was merged or closed. */
export const prClosed: TimeOf = (c) => c.snapshot.closedAt;

/** When GitHub last changed the pull request. */
export const prUpdated: TimeOf = (c) => c.snapshot.updatedAt;

/** No time: GitHub does not say when a pull request's mergeability changed. */
export const noTime: TimeOf = () => undefined;
