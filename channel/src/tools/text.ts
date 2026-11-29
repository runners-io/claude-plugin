/** The wording the tools share: the description fragments, the closing notes, and how watches and mutes are said. */
import { relaunchSentence } from "../../../lib/launch.mjs";
import type { EventKind } from "../events/registry.ts";
import { NAMES_LABEL } from "../sanitize.ts";
import type { Involves } from "../scopes.ts";
import { EVENT_KINDS } from "../state.ts";
import { AUTO_QUIET_KINDS, MAX_SUBSCRIPTIONS, type Mute } from "../subscriptions.ts";

/** The line every subscribe answer and the PR hook end on: the server cannot tell whether the channel is on. */
export const CHANNEL_NOTE =
  'Results arrive as <channel source="runners-io"> events if this session was started with the runners-io channel; if none arrive, call ci_status to check.';

/**
 * What a watch costs, in the subscribe description, so Claude knows the cap and the GitHub limit it shares with gh
 * before it subscribes. The figures are those in docs/events.md and docs/configuration.md.
 */
export const WATCH_COST =
  "Each watch reads GitHub on the user's own GitHub login and its hourly limit, shared with gh: about 24 GitHub requests an hour " +
  "while the pull request is quiet, more while its CI runs, and about 60 GraphQL points an hour for the review kinds " +
  `(a watch whose events name no review kind costs no review reads). A session watches at most ${MAX_SUBSCRIPTIONS} pull requests.`;

/**
 * What a repository scope is and costs, in the subscribe description, so the choice is made knowing it: a scope's
 * pull requests are watches like any other, inside the same cap, and `involves` is decided from the list alone. By
 * default a scope covers only the login's own pull requests: other people's are an explicit choice.
 */
export const SCOPE_COST =
  ' With scope: "repo", it watches the open pull requests the signed-in GitHub login opened in the whole repository instead, ones opened later included, with no further ' +
  "subscribe call, and keeps that for this project across restarts; after gh pr create there, call subscribe only if no scope covers the " +
  "repository (list_subscriptions shows the scopes). Each pull request a scope holds is a watch like any other: it costs the same and " +
  `counts towards the same ${MAX_SUBSCRIPTIONS}, so a scope takes only the places nothing else has, the newest open pull requests first, and ` +
  "says how many it left out (list_subscriptions shows them too); a subscribe for one pull request takes the place of the scope's oldest. " +
  "Reading the repository's list is one more request a minute, free while the list is unchanged; the newest 100 open pull requests are read. " +
  `A scope's pull requests push what the current branch's does: every kind but ${AUTO_QUIET_KINDS.join(", ")}. ` +
  "Other people's pull requests are covered only when asked for by name, so pass these only if the user asks: " +
  'involves: "me" widens the scope to pull requests the login opened, is assigned to or is asked to review, read from ' +
  "that list with no further request (one the login only commented on, or was asked to review as a member of a team, is not counted), " +
  'and involves: "all" to every open pull request in the repository.';

/** Whose pull requests are watched unasked, in the subscribe description: the user's own. Anybody else's by name. */
export const OWN_ONLY =
  "Only pull requests the signed-in GitHub login opened are watched without being named: for somebody else's, pass repo and pr, " +
  "and only if the user asks, since its events carry that person's text into the session. ";

/** Said when live events are off. The relaunch is launch.mjs's sentence, as the launch notice says it. */
export const EVENTS_OFF_NOTE =
  "But live CI events are OFF in this session: it was started without the channel flag, so nothing will be pushed. " +
  `To turn them on, ${relaunchSentence(null)}; /runners-io:setup-github sets claude-gh up. ci_status still reads a PR's state on request.`;

/** The line a subscribe answer ends on: how results arrive, or that they will not. */
export const arrivalNote = (liveEvents: boolean | undefined): string =>
  liveEvents === false ? EVENTS_OFF_NOTE : CHANNEL_NOTE;

/** The watched kinds in words. */
export const label = (events: ReadonlySet<EventKind> | EventKind[] | "all"): string => {
  if (events === "all") return "all events";
  const list = [...events];
  // Most kinds (the automatic watch's default): say which are left out, not the many that are not.
  const left = EVENT_KINDS.filter((k) => !list.includes(k));
  return list.length > left.length ? `all events but ${left.join(", ")}` : list.join(", ");
};

/** What a scope covers, in words: "every open pull request you opened in acme/widgets". */
export const covers = (repo: string, involves: Involves, joiner = " in "): string =>
  `every open pull request${involves === "mine" ? " you opened" : ""}${joiner}${repo}${involves === "me" ? " that involves you" : ""}`;

/** One mute in words. A workflow's name is the repository's: it comes last, quoted, after the names label. */
export function muteText(m: Mute): string {
  const parts = [
    m.kinds ? [...m.kinds].join(", ") : "every event",
    m.repo && m.pr ? `on ${m.repo} PR #${m.pr}` : "on every pull request",
    m.workflow ? "of the workflow named at the end" : "",
    m.untilBranchChange ? "(unsubscribed as the current branch's pull request: until the branch changes)" : "",
    m.whileScoped ? "(unsubscribed while a scope covers its repository: until it closes or the scope ends)" : "",
  ];
  return `${parts.filter(Boolean).join(" ")}.${m.workflow ? ` ${NAMES_LABEL} workflow ${JSON.stringify(m.workflow)}.` : ""}`;
}

/** A mute as the event log records it. */
export function muteLog(m: Mute): Record<string, unknown> {
  return { repo: m.repo ?? null, pr: m.pr ?? null, kinds: m.kinds ? [...m.kinds] : null, workflow: m.workflow ?? null };
}
