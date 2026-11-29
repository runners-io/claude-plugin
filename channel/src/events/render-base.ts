/** The text of the `base.*` events: the base branch of watched pull requests turned red, or green again. */
import { isRepoName } from "../../../lib/github-names.mjs";
import { clean, fenced, nameField, quotedList, safeLink } from "../sanitize.ts";
import type { ChangeDetails, EventText, Snapshot } from "./types.ts";

/** "PR #7", "PRs #7 and #8", "PRs #7, #8 and #9". */
function prList(prs: readonly number[] | undefined, fallback: number): string {
  const list = (prs?.length ? prs : [fallback]).slice(0, 10).map((n) => `#${n}`);
  if (list.length === 1) return `PR ${list[0]}`;
  return `PRs ${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** The link to the base branch's push runs on GitHub, or "". */
function baseLink(s: Snapshot): string {
  if (!isRepoName(s.repo) || !s.baseRef) return "";
  return safeLink(`https://github.com/${s.repo}/actions?query=${encodeURIComponent(`branch:${s.baseRef} event:push`)}`);
}

/** base.red: a failure on a watched pull request may be the base branch's. */
export function red(c: ChangeDetails): EventText {
  const s = c.snapshot;
  return {
    what: "The base branch is red.",
    nextStep:
      `A failure on ${prList(c.prs, s.pr)} may be the base branch's, not the PR's: ` +
      "check the base branch before changing code, and do not merge while it is red. Tell the user if they were about to merge.",
    link: baseLink(s),
    names: fenced(nameField("base branch", clean(s.baseRef, 60)), ["failing workflows", quotedList(c.failing)]),
  };
}

/** base.green. */
export function green(c: ChangeDetails): EventText {
  const s = c.snapshot;
  return {
    what: `The base branch of PR #${s.pr} is green again.`,
    nextStep: "Tell the user if a merge was waiting on it. Otherwise no action is needed.",
    link: baseLink(s),
    names: fenced(nameField("base branch", clean(s.baseRef, 60))),
  };
}
