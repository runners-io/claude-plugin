/** The limits one session watches and is told within. */
import { MAX_HOOK_SUBSCRIPTIONS, MAX_SUBSCRIPTIONS } from "../subscriptions.ts";

/**
 * The most messages one session is sent in an hour, across every PR it watches. Every event puts text from the
 * repository into the session, so the total is bounded as well as each PR.
 */
export const SESSION_EVENTS_PER_HOUR = 120;

/** The limits a session watches within (deps.limits overrides any of them, for tests). */
export const DEFAULT_LIMITS = {
  total: MAX_SUBSCRIPTIONS,
  hook: MAX_HOOK_SUBSCRIPTIONS,
  eventsPerPr: 20,
  eventWindowMs: 10 * 60_000,
  /** Across every PR: at most this many messages a session is sent in `sessionWindowMs` (heldBack past it). */
  sessionEvents: SESSION_EVENTS_PER_HOUR,
  sessionWindowMs: 60 * 60_000,
};

/** The limits in force for one session. */
export type Limits = typeof DEFAULT_LIMITS;

/** A read repeated every N ms accepts a stored answer younger than N ms less this margin. */
export const FRESH_MARGIN_MS = 1000;
