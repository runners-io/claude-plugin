/**
 * One change as one channel message: a short line Claude can act on, and meta attributes for routing. Also the
 * plain-text state summary the tools return.
 *
 * Each kind's text is written by its row of the event registry (events/registry.ts), the attributes by
 * events/meta.ts, and every piece of untrusted text passes through sanitize.ts, which is the security boundary.
 */

import { metaOf } from "./events/meta.ts";
import { where } from "./events/parts.ts";
import { eventOf } from "./events/registry.ts";
import type { Snapshot } from "./events/types.ts";
import type { GhProblem, RunInfo } from "./github/types.ts";
import { clean, NAMES_LABEL, quote, safeLink } from "./sanitize.ts";
import { type Change, outcome } from "./state.ts";

/** One channel message: its text, and the attributes of its `<channel>` tag. */
export interface ChannelMessage {
  readonly content: string;
  readonly meta: Record<string, string>;
}

/**
 * The last sentence of our own in every event: an event is acted on or answered, never left unread. It names the
 * conversation, because on a review event a bare "reply" could be read as a reply on GitHub.
 */
export const REPLY = "Tell the user in one line, in this conversation: what you did, or why you are not acting.";

/**
 * One change as a channel message. `viewer` is the signed-in login, or null when it is not known.
 *
 * Every event is: what happened, what to do now, the one-line reply (REPLY), a link, and then the names. The names
 * stay last, after NAMES_LABEL. The reply is the last thing in our own words.
 */
export function toMessage(c: Change, viewer: string | null = null): ChannelMessage {
  const { what, nextStep, link = "", names = "" } = eventOf(c.kind).render(c, viewer);
  const content = `${what} ${nextStep} ${REPLY} ${link} ${names}`;
  // An empty link or names part leaves a double space behind, which is collapsed here.
  return { content: content.replace(/ {2,}/g, " ").trim(), meta: metaOf(c) };
}

/** A run's state in a word or two, for describe(). */
function runState(r: RunInfo): string {
  if (r.status === "waiting" || r.conclusion === "action_required") return "waiting for approval";
  if (r.status !== "completed") return r.status === "in_progress" ? "running" : "queued";
  const o = outcome(r.conclusion);
  return o === "succeeded" ? "passed" : o === "ignored" ? "skipped" : o;
}

/** The PR's state in a few lines, for the subscribe and ci_status answers and the start-up message. */
export function describe(s: Snapshot): string {
  const merge =
    s.state !== "open"
      ? s.state
      : s.mergeableState === "dirty"
        ? "open, has a merge conflict"
        : s.mergeableState === "unknown"
          ? "open, mergeability not known yet"
          : "open, no merge conflict";
  const head = `${clean(s.repo, 140)} ${where(s)}: ${merge}. ${safeLink(s.prUrl)}`.trim();
  // The branch and every workflow name come after NAMES_LABEL, quoted, as in the events.
  const branch = clean(s.headRef, 60);
  const lines = s.runs.map((r) =>
    `- ${quote(clean(r.name) || "a workflow")}: ${runState(r)} ${safeLink(r.htmlUrl)}`.trimEnd(),
  );
  const named = [...(branch ? [`branch ${quote(branch)}`] : []), ...lines];
  return [
    head,
    ...(named.length ? [NAMES_LABEL, ...named] : []),
    ...(s.runs.length ? [] : ["no workflow runs yet for this commit."]),
  ].join("\n");
}

/**
 * What to tell Claude when there is no usable GitHub login. Each names the setup-github skill, which installs gh
 * with the user's agreement and has them sign in.
 */
export function setupText(problem: GhProblem): string {
  const lead = "runners.io CI channel: no CI results can reach this session yet, because ";
  if (problem.kind === "not_installed") {
    return (
      `${lead}the GitHub CLI (gh) is not installed. Use the runners-io setup-github skill to install it, ` +
      "with the user's agreement, and sign in. The channel starts watching by itself once gh is signed in."
    );
  }
  return (
    `${lead}the GitHub CLI (gh) is not signed in to github.com. Use the runners-io setup-github skill: ` +
    "the user signs in by typing `! gh auth login --web --scopes repo` in the prompt. The channel starts watching by itself once gh is signed in."
  );
}

/** Once, when gh's classic token has no `repo` scope: a private repository's PRs then answer only 404. */
export function scopeMessage(): ChannelMessage {
  return {
    content:
      "runners.io CI channel: the GitHub CLI's login has no repo scope, so the channel cannot see pull requests in private " +
      "repositories. If you work on one, the user types `! gh auth refresh --hostname github.com --scopes repo` in the prompt. " +
      "Public repositories work as they are.",
    meta: { kind: "channel_github_setup_needed", problem: "no_repo_scope" },
  };
}

/** setupText() as a channel message. */
export function setupMessage(problem: GhProblem): ChannelMessage {
  return { content: setupText(problem), meta: { kind: "channel_github_setup_needed", problem: problem.kind } };
}
