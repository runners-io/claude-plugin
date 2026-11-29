/** subscribe: watch one pull request, or set a scope that watches a whole repository's. */

import type { EventKind } from "../events/registry.ts";
import type { Snapshot } from "../events/types.ts";
import { internalError } from "../faults.ts";
import { describe } from "../format.ts";
import { DEFAULT_INVOLVES, INVOLVES, type Involves } from "../scopes.ts";
import { EVENT_KINDS } from "../state.ts";
import { AUTO_QUIET_KINDS, MAX_SUBSCRIPTIONS } from "../subscriptions.ts";
import { parseEvents, resolveTarget, scopeRepo, scopeStore } from "./args.ts";
import { type Context, err } from "./context.ts";
import { define, scopeArg, target } from "./schema.ts";
import { arrivalNote, covers, label, OWN_ONLY, SCOPE_COST, WATCH_COST } from "./text.ts";
import type { ToolDef, ToolResult } from "./types.ts";

type Args = Record<string, unknown>;
type Pull = { repo: string; pr: number };

/** The tool as listed. With a scope store, it also offers scope and involves. */
export const def = (withScopes: boolean): ToolDef =>
  define(
    "subscribe",
    "Watch a pull request's CI",
    "Push this pull request's CI results and merge-conflict changes into the session as they happen. Call it after you open a pull request, " +
      "or when the user asks you to watch one. Answers the PR's current state; after that only changes are pushed. " +
      `events limits what is pushed (default: all of ${EVENT_KINDS.join(", ")}). ` +
      OWN_ONLY +
      WATCH_COST +
      (withScopes ? SCOPE_COST : ""),
    {
      ...target,
      events: {
        type: "array",
        items: { type: "string", enum: [...EVENT_KINDS] },
        description: "Kinds to push. Omit for all.",
      },
      ...(withScopes
        ? {
            scope: scopeArg,
            involves: {
              type: "string",
              enum: [...INVOLVES],
              description:
                "With scope: mine (default): only pull requests you opened. Only if the user asks for other people's: me, those you opened, are assigned to or are asked to review " +
                "(not ones you only commented on), or all, every open pull request.",
            },
          }
        : {}),
    },
  );

/** Sets a repository scope for the project. */
async function setScope(args: Args, ctx: Context): Promise<ToolResult> {
  const scopes = scopeStore(ctx, args);
  if (!scopes.ok) return err(scopes.text);
  if (args.pr !== undefined) return err("A scope takes no pr: it covers every open pull request in the repository.");
  if (args.events !== undefined) {
    return err(
      `A scope takes no events: its pull requests push every kind but ${AUTO_QUIET_KINDS.join(", ")}. Subscribe to one pull request with events to hear those.`,
    );
  }
  // Omitted: the login's own pull requests only. Other people's are covered when asked for by name.
  const involves = args.involves ?? DEFAULT_INVOLVES;
  if (!INVOLVES.includes(involves as Involves)) return err('involves must be "mine", "me" or "all".');
  const chosen = involves as Involves;
  const r = await scopeRepo(ctx, args);
  if (!r.ok) return err(r.text);
  const added = scopes.store.add({ kind: "repo", repo: r.repo, involves: chosen, events: "all" });
  if (!added.ok) return err(added.text);
  ctx.log.write("scope_set", { repo: r.repo, kind: "repo", involves, saved: added.saved });
  const kept = added.saved
    ? "It is kept for this project, so a restarted session goes on watching."
    : `It holds for this session only. ${scopes.store.problem ?? ""}`.trim();
  return {
    text:
      `Watching ${covers(r.repo, chosen)}. A pull request ${chosen === "mine" ? "you open" : "opened"} there later is watched with no subscribe call. ${kept} ` +
      (chosen === "mine"
        ? 'Other people\'s pull requests are not covered: only if the user asks for them, involves: "me" adds those you are assigned to or asked to review, and involves: "all" covers everybody\'s. '
        : "") +
      `Each one held counts towards the ${MAX_SUBSCRIPTIONS} pull requests a session watches: the newest that fit are held, and you are told ` +
      "how many are left out; list_subscriptions shows what the scope holds, within about a minute.\n" +
      arrivalNote(ctx.liveEvents),
  };
}

/**
 * The refusal for a pull request taken from the branch that the signed-in login did not open, or null when it is
 * theirs. Not named is not asked for: the branch can be a colleague's, and their pull request carries their text into
 * the session. Not knowing the login is not a yes. Naming the pull request is the opt-in, and the refusal says how.
 */
async function refuseNotOwn(ctx: Context, t: Pull, snap: Snapshot): Promise<ToolResult | null> {
  const login = await ctx.gh.viewerLogin();
  const me = login.kind === "ok" && login.value ? login.value.toLowerCase() : null;
  const named = `call subscribe with repo: "${t.repo}" and pr: ${t.pr}`;
  if (me === null) {
    return err(
      `GitHub did not say which login is signed in, so the channel cannot tell whether the current branch's pull request, ${t.repo} PR #${t.pr}, is yours, and it is not subscribed. ` +
        `To watch it whoever opened it, ${named}.`,
    );
  }
  if ((snap.author ?? "").toLowerCase() !== me) {
    return err(
      `The current branch's pull request, ${t.repo} PR #${t.pr}, was not opened by the signed-in GitHub login, so it is not subscribed: only your own pull requests are watched unless one is named. ` +
        `Watch it only if the user asks: ${named}.`,
    );
  }
  return null;
}

/** In a full session, gives up the oldest pull request a scope holds, and says so. Otherwise does nothing. */
function makeRoom(ctx: Context, full: boolean): string {
  const room = full && ctx.subs.list().length >= MAX_SUBSCRIPTIONS ? ctx.subs.oldestScopeEntry() : undefined;
  if (!room) return "";
  ctx.subs.remove(room.repo, room.pr);
  ctx.log.write("unsubscribe", { repo: room.repo, pr: room.pr, source: "scope", reason: "scope_cap" });
  return ` The session was full, so ${room.repo} PR #${room.pr}, the oldest its scope held, is no longer watched.`;
}

/** Adds the watch of an open pull request whose state was just read, and answers that state. */
function watch(ctx: Context, t: Pull, events: EventKind[] | "all", snap: Snapshot, full: boolean): ToolResult {
  const watchedBefore = ctx.subs.list().length;
  const isNew = !ctx.subs.get(t.repo, t.pr);
  const gaveWay = makeRoom(ctx, full);
  // A PR already watched keeps the state the poller last saw as its baseline, and this read only answers the
  // call: taking it as the baseline would swallow whatever changed since the last poll. A PR seen for the
  // first time (or a hand-over not yet looked at) starts from this read.
  const seen = ctx.subs.get(t.repo, t.pr)?.last ?? null;
  ctx.subs.add({ repo: t.repo, pr: t.pr, events, source: "tool", last: seen ?? snap });
  // A new watch is let in only when there is room, or after a scope gives up a place. So it cannot take the
  // session past the most it watches, unless this code is wrong (faults.ts).
  if (isNew && ctx.subs.list().length > Math.max(MAX_SUBSCRIPTIONS, watchedBefore)) internalError("watch_cap_exceeded");
  // Asked for by name: a mute of the whole pull request no longer holds. Kind and workflow mutes stay.
  const lifted = ctx.subs.mutes.remove({ repo: t.repo, pr: t.pr });
  ctx.log.write("subscribe", {
    repo: t.repo,
    pr: t.pr,
    source: "tool",
    events: events === "all" ? "all" : [...events],
  });
  return {
    text: `Subscribed to ${t.repo} PR #${t.pr} (${label(events)})${lifted ? "; its mute is lifted" : ""}.${gaveWay}\n${describe(snap)}\n${arrivalNote(ctx.liveEvents)}`,
  };
}

/** What a subscribe call does. */
export async function handle(args: Args, ctx: Context): Promise<ToolResult> {
  if (args.scope !== undefined) return setScope(args, ctx);
  if (args.involves !== undefined) return err('involves goes with scope: "repo".');
  const events = parseEvents(args.events);
  if (!events.ok) return err(events.text);
  const t = await resolveTarget(ctx, args);
  if (!t.ok) return err(t.text);
  // At the cap, a pull request asked for by name takes the place of the oldest one a scope holds: a scope only
  // fills the places nobody asked for. With none to give up, the subscribe is refused.
  const full = !ctx.subs.get(t.repo, t.pr) && ctx.subs.list().length >= MAX_SUBSCRIPTIONS;
  if (full && !ctx.subs.oldestScopeEntry()) {
    return err(
      `This session already watches ${MAX_SUBSCRIPTIONS} pull requests, the most it will. ` +
        "Call unsubscribe for one it no longer needs (list_subscriptions shows them), then subscribe again.",
    );
  }
  const snap = await ctx.read(t.repo, t.pr);
  if ("text" in snap) return snap;
  if (snap.state !== "open")
    return { text: `${describe(snap)}\nThe pull request is ${snap.state}, so it is not subscribed.` };
  // With no pr passed, only a pull request the signed-in login opened is taken.
  const refused = args.pr === undefined ? await refuseNotOwn(ctx, t, snap) : null;
  return refused ?? watch(ctx, t, events.events, snap, full);
}
