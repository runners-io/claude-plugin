// Rules shared by the channel (bundled) and the event-log summary script, which re-applies them to what GitHub
// says happened, to find an event the channel should have sent and did not.
// Plain JavaScript, so a script can run it on Node 20 without a build. The types are in rules.d.mts.

import { FAILED_CONCLUSIONS } from "../../lib/conclusions.mjs";

/**
 * The longest (ms) a finished pull request goes between two looks (cadence.ts lookEveryMs), before rate pressure
 * stretches it. The summary script uses it to tell a change no look could have seen.
 */
export const FINISHED_MAX_MS = 300_000;

/** How often (ms) a watched base branch is read while one of its PRs is busy (poller.ts checkBases). */
export const BASE_EVERY_MS = 60_000;
/** How often (ms) a watched base branch is read once all its PRs have settled. */
export const BASE_IDLE_MS = 600_000;

// The base branch is red when the latest completed run of any workflow on it failed.

const FAILED = new Set(FAILED_CONCLUSIONS);
const COUNTED = new Set(["success", "neutral", ...FAILED_CONCLUSIONS]);

/**
 * Each workflow's newest completed, counted run. The poller merges this into the next read of a base, because a read
 * is a window of the newest runs: a workflow missing from the window keeps its last verdict.
 */
export function latestPerWorkflow(runs) {
  const latest = new Map();
  const sorted = [...(runs ?? [])]
    .filter((r) => r && r.status === "completed" && COUNTED.has(r.conclusion))
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  for (const r of sorted) if (!latest.has(r.name)) latest.set(r.name, r);
  return [...latest.values()];
}

/**
 * Which workflows are red now, and the GitHub time of the newest result that decided it. `runs` is GitHub's workflow
 * runs on the base branch (push events), in any order.
 */
export function baseVerdict(runs) {
  const latest = new Map(latestPerWorkflow(runs).map((r) => [r.name, r]));
  const failing = [...latest.values()]
    .filter((r) => FAILED.has(r.conclusion))
    .map((r) => String(r.name))
    .sort();
  const times = [...latest.values()]
    .map((r) => String(r.updated_at ?? r.created_at ?? ""))
    .filter(Boolean)
    .sort();
  return { red: failing.length > 0, failing, at: times.at(-1) ?? null };
}
