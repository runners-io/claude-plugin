/**
 * The send path: every message the poller pushes goes through `send`, which decides whether it is wanted, muted or
 * over a budget, pushes it, and records the outcome in the event log.
 *
 * Two budgets bound what a session is told, because every event carries text from the repository: one per pull
 * request (a window of `eventWindowMs`) and one for the whole session (`sessionWindowMs`). Each says once that it is
 * holding events back, and a pull request's state is sent once its window reopens.
 */
import { errorMessage } from "../../../lib/errors.mjs";
import type { EventLog } from "../eventlog.ts";
import { type EventKind, eventOf, kindsWhere } from "../events/registry.ts";
import type { Snapshot } from "../events/types.ts";
import { type ChannelMessage, describe, REPLY, toMessage } from "../format.ts";
import type { GitHubClient } from "../github/client.ts";
import { clean, safeLink } from "../sanitize.ts";
import type { Change } from "../state.ts";
import type { Subscriptions } from "../subscriptions.ts";
import type { Limits } from "./limits.ts";
import type { Part } from "./part.ts";

/**
 * Pushes one message, or records why it was not pushed. `change`: what the message is about, null for a notice.
 * `wanted` false: the subscription does not ask for it (`reason` says why else). `extra`: more event-log fields.
 */
export type Send = (
  message: ChannelMessage,
  change: Change | null,
  wanted?: boolean,
  reason?: string,
  extra?: Record<string, unknown>,
) => Promise<void>;

/** What the outbox needs from outside. */
export interface OutboxDeps {
  readonly notify: (message: ChannelMessage) => Promise<void>;
  readonly events: EventLog;
  readonly subs: Subscriptions;
  readonly now: () => number;
  readonly limits: Limits;
}

/** The send path of one session. */
export interface Outbox extends Part {
  readonly send: Send;
  /** For each throttled pull request whose window has room again: one summary of the state it reached. */
  resume(): Promise<void>;
}

interface State {
  /**
   * Per PR, when each event of the current window was sent. Past limits.eventsPerPr the PR gets one
   * channel_throttled and then nothing until the window moves on.
   */
  readonly sentAt: Map<string, number[]>;
  /** Per PR the throttle holds back this window: whether its notice was sent. */
  readonly throttledPrs: Map<string, { noticed: boolean }>;
  /** Per PR: the head commit whose first ci.workflow_failed was sent past the throttle (THROTTLE_EXEMPT_KINDS). */
  readonly firstFailureFor: Map<string, string>;
  /** Across every PR: when each message of the session's current window was sent (at most limits.sessionEvents). */
  sessionSent: number[];
  /** When the one heldBack notice of a spent session window was sent. */
  heldBackAt: number;
}

/** A message on its way out, with the event-log fields that record it. */
interface Outgoing {
  readonly message: ChannelMessage;
  readonly fields: Record<string, unknown>;
}

/** Said once when a PR's events pass the budget. Until the window moves on, only the exempt kinds are pushed for it. */
function throttled(repo: string, pr: string, windowMs: number): ChannelMessage {
  return {
    content:
      `${repo} PR #${pr} changed more often than this session is told about in ${Math.round(windowMs / 60_000)} minutes, ` +
      "so further events for it are held back for now; its all-done summary, a merge or close, and the first failure on a commit are still sent, " +
      "and its state is sent once the events are no longer held back. Call ci_status for its current state.",
    meta: { kind: "channel_throttled", repo, pr },
  };
}

/** Sent once when a throttled PR's window reopens: the state it reached while its events were held back. */
function resumed(s: Snapshot): ChannelMessage {
  return {
    content: `Events for this pull request are no longer held back. Its state now, which may include what was held back: ${REPLY}\n${describe(s)}`,
    meta: { kind: "channel_resumed", repo: s.repo, pr: String(s.pr) },
  };
}

/**
 * The kinds the per-PR throttle never holds back: what the user is waiting for (ci.run_all_done) and the end of the
 * pull request. The first ci.workflow_failed on each head commit is exempt too (send). Each is bounded by the PR's
 * own life, so they cannot flood. They still count towards the window and the session's hourly budget.
 */
export const THROTTLE_EXEMPT_KINDS: readonly EventKind[] = kindsWhere((e) => e.throttleExempt);

/** Said once an hour while the session's own budget is spent; nothing more is pushed until the hour moves on. */
function heldBack(windowMs: number): ChannelMessage {
  return {
    content:
      `This session has been told about as many CI and pull-request events as it is told about in ${Math.round(windowMs / 60_000)} minutes, ` +
      "so further events, on every watched pull request, are being held back for now. Call ci_status for a pull request's current state.",
    meta: { kind: "channel_held_back" },
  };
}

/** GitHub's own time for a change: the change's own (`at`), or what its kind's row of the registry reads. */
export function githubTime(c: Change): string | undefined {
  return c.at || eventOf(c.kind).githubTime(c);
}

/** The fields only some kinds of change have: its labels, a base's failing workflows, a review's link. */
function detailFields(change: Change): Record<string, unknown> {
  return {
    ...(change.labelsAdded
      ? {
          labels_added: change.labelsAdded.map((l) => clean(l, 40)),
          labels_removed: (change.labelsRemoved ?? []).map((l) => clean(l, 40)),
        }
      : {}),
    ...(change.failing
      ? { failing: change.failing.map((name) => clean(name)), base: change.snapshot.baseRef ?? null }
      : {}),
    // A review's or a thread's link: its id is what the summary's GitHub check matches it by.
    ...(change.review?.url ? { review_url: safeLink(change.review.url) || null } : {}),
  };
}

/**
 * What the event log keeps about one pushed (or held back) message, with its latency: the ms from GitHub's own
 * timestamp for the change to `now`. A merge-conflict change has no GitHub time, so its latency is null.
 */
export function eventFields(message: ChannelMessage, change: Change | null, now: number): Record<string, unknown> {
  const m = message.meta;
  const fields: Record<string, unknown> = { kind: m.kind, repo: m.repo ?? null, pr: m.pr ? Number(m.pr) : null };
  if (!change) return { ...fields, latency_ms: null };
  const at = githubTime(change);
  return {
    ...fields,
    sha: change.snapshot.headSha,
    run_id: change.run?.id ?? null,
    // Workflow names are chosen by whoever pushed; cleaned as in the message, so the log holds no terminal escapes.
    workflow: change.run ? clean(change.run.name) : null,
    conclusion: change.run?.conclusion ?? change.conclusion ?? null,
    github_at: at ?? null,
    latency_ms: at ? Math.max(0, now - Date.parse(at)) : null,
    ...detailFields(change),
    ...(change.run ? { run_attempt: change.run.runAttempt } : {}),
  };
}

/**
 * The message for a change. A failure's wording depends on whose PR it is (events/parts.ts `notYours`), so for the two
 * failure kinds the signed-in login is looked up; the client caches it for hours, so this costs a request a session.
 */
export async function messageFor(gh: GitHubClient, change: Change): Promise<ChannelMessage> {
  if (change.kind !== "ci.workflow_failed" && change.kind !== "ci.job_failed") return toMessage(change);
  const me = await gh.viewerLogin();
  return toMessage(change, me.kind === "ok" ? me.value : null);
}

/** Records a message that is not pushed, and why. */
function filtered(o: OutboxDeps, fields: Record<string, unknown>, reason?: string): void {
  o.events.write("event", { ...fields, outcome: "filtered", ...(reason ? { reason } : {}) });
}

/** Whether this session's mutes (the mute tool, or an unsubscribed automatic watch) hold the change back. */
function muted(o: OutboxDeps, change: Change): boolean {
  const mute = o.subs.mutes.matching({
    repo: change.snapshot.repo,
    pr: change.snapshot.pr,
    kind: change.kind,
    workflow: change.run ? clean(change.run.name) : "",
  });
  return mute !== undefined;
}

async function notifyAndLog(o: OutboxDeps, out: Outgoing): Promise<void> {
  try {
    await o.notify(out.message);
    o.events.write("event", { ...out.fields, outcome: "sent" });
  } catch (error) {
    o.events.write("event", { ...out.fields, outcome: "error", error: errorMessage(error) });
    throw error;
  }
}

/** The session's budget is spent: the message is held back, and the heldBack notice is sent once a window. */
async function overBudget(
  o: OutboxDeps,
  s: State,
  fields: Record<string, unknown>,
  extra: Record<string, unknown>,
): Promise<void> {
  filtered(o, fields, "budget");
  if (o.now() - s.heldBackAt < o.limits.sessionWindowMs) return;
  s.heldBackAt = o.now();
  const message = heldBack(o.limits.sessionWindowMs);
  return notifyAndLog(o, { message, fields: { ...eventFields(message, null, o.now()), ...extra } });
}

/**
 * The per-PR budget, for a message that names a pull request: what to push in the message's place, or null when
 * nothing is. Past the budget the PR gets one channel_throttled a window; an exempt kind is pushed and marked.
 */
function throttle(
  o: OutboxDeps,
  s: State,
  out: Outgoing,
  change: Change | null,
  extra: Record<string, unknown>,
): Outgoing | null {
  const meta = out.message.meta as Record<string, unknown>;
  if (typeof meta.repo !== "string" || typeof meta.pr !== "string") return out;
  const key = `${meta.repo.toLowerCase()}#${meta.pr}`;
  const recent = (s.sentAt.get(key) ?? []).filter((t) => o.now() - t < o.limits.eventWindowMs);
  s.sentAt.set(key, recent);
  const firstFailure = change?.kind === "ci.workflow_failed" && s.firstFailureFor.get(key) !== change.snapshot.headSha;
  const exempt =
    change !== null && ((THROTTLE_EXEMPT_KINDS as readonly string[]).includes(change.kind) || firstFailure);
  if (firstFailure && change) s.firstFailureFor.set(key, change.snapshot.headSha);
  const over = recent.length >= o.limits.eventsPerPr;
  let pushed = out;
  if (!exempt && over) {
    filtered(o, out.fields, "throttled");
    if (s.throttledPrs.get(key)?.noticed) return null;
    s.throttledPrs.set(key, { noticed: true });
    const message = throttled(meta.repo, meta.pr, o.limits.eventWindowMs);
    pushed = { message, fields: { ...eventFields(message, null, o.now()), ...extra } };
  } else if (over) {
    pushed = { message: out.message, fields: { ...out.fields, throttle_exempt: true } };
  }
  recent.push(o.now());
  return pushed;
}

async function send(
  o: OutboxDeps,
  s: State,
  message: ChannelMessage,
  change: Change | null,
  wanted: boolean,
  reason: string | undefined,
  extra: Record<string, unknown>,
): Promise<void> {
  const fields = { ...eventFields(message, change, o.now()), ...extra };
  if (!wanted) return filtered(o, fields, reason);
  if (change && muted(o, change)) return filtered(o, fields, "muted");
  s.sessionSent = s.sessionSent.filter((t) => o.now() - t < o.limits.sessionWindowMs);
  if (s.sessionSent.length >= o.limits.sessionEvents) return overBudget(o, s, fields, extra);
  const out = throttle(o, s, { message, fields }, change, extra);
  if (out === null) return;
  s.sessionSent.push(o.now());
  return notifyAndLog(o, out);
}

async function resume(o: OutboxDeps, s: State): Promise<void> {
  for (const key of [...s.throttledPrs.keys()]) {
    const recent = (s.sentAt.get(key) ?? []).filter((t) => o.now() - t < o.limits.eventWindowMs);
    if (recent.length >= o.limits.eventsPerPr) continue;
    s.throttledPrs.delete(key);
    const last = o.subs.list().find((e) => e.key === key)?.last;
    if (last && last.state === "open") await send(o, s, resumed(last), null, true, undefined, {});
  }
}

function forget(s: State, watched: ReadonlySet<string>): void {
  const perPr: Map<string, unknown>[] = [s.sentAt, s.throttledPrs, s.firstFailureFor];
  for (const map of perPr) for (const key of map.keys()) if (!watched.has(key)) map.delete(key);
}

/** One session's send path, with nothing sent yet. */
export function createOutbox(o: OutboxDeps): Outbox {
  const s: State = {
    sentAt: new Map(),
    throttledPrs: new Map(),
    firstFailureFor: new Map(),
    sessionSent: [],
    heldBackAt: Number.NEGATIVE_INFINITY,
  };
  return {
    send: (message, change, wanted = true, reason, extra = {}) => send(o, s, message, change, wanted, reason, extra),
    resume: () => resume(o, s),
    forget: (watched) => forget(s, watched),
    size: () => ({ sentAt: s.sentAt.size }),
  };
}
