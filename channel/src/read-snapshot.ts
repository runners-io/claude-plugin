/** Reads one pull request's state from GitHub: the tools read it on request, and the poller on every look. */

import type { Snapshot } from "./events/types.ts";
import type { GitHubClient } from "./github/client.ts";
import type { ApiResult, PullInfo } from "./github/types.ts";

type Runs = Snapshot["runs"];

/**
 * The runs on an open PR's head. Those of `reuse` stand in for a fresh read when the PR has not changed since (same
 * head, same updated time).
 */
async function runsOf(
  gh: GitHubClient,
  repo: string,
  p: PullInfo,
  open: boolean,
  reuse: Snapshot | null,
): Promise<ApiResult<Runs>> {
  if (!open || !p.headSha) return { kind: "ok", value: [] };
  const unchanged =
    reuse !== null && reuse.headSha === p.headSha && reuse.updatedAt === p.updatedAt && p.updatedAt !== undefined;
  if (unchanged) return { kind: "ok", value: reuse.runs };
  return gh.runsForSha(repo, p.headSha, { ref: p.headRef, repo: p.headRepo });
}

/** The fields of a snapshot GitHub does not always give, in the order a snapshot holds them. */
function optional(p: PullInfo) {
  return {
    ...(p.closedAt ? { closedAt: p.closedAt } : {}),
    ...(p.createdAt ? { createdAt: p.createdAt } : {}),
    ...(p.author ? { author: p.author } : {}),
    ...(p.headRepo ? { headRepo: p.headRepo } : {}),
    ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
    ...(p.baseRef ? { baseRef: p.baseRef } : {}),
    ...(p.draft !== undefined ? { draft: p.draft } : {}),
    ...(p.labels ? { labels: p.labels } : {}),
    ...(p.bodyHash ? { bodyHash: p.bodyHash } : {}),
  };
}

/**
 * The PR and its head's runs. `reuseRunsOf`: a snapshot whose runs stand in for a fresh read when the PR has not
 * changed since (same head, same updated time), so a settled PR costs one request a look, not two.
 */
export async function fetchSnapshot(
  gh: GitHubClient,
  repo: string,
  pr: number,
  reuseRunsOf: Snapshot | null = null,
): Promise<ApiResult<Snapshot>> {
  const pull = await gh.getPull(repo, pr);
  if (pull.kind !== "ok") return pull;
  const p = pull.value;
  const state = p.merged ? "merged" : p.state === "closed" ? "closed" : "open";
  const runs = await runsOf(gh, repo, p, state === "open", reuseRunsOf);
  if (runs.kind !== "ok") return runs;
  return {
    kind: "ok",
    value: {
      repo,
      pr,
      state,
      headSha: p.headSha,
      headRef: p.headRef,
      mergeableState: p.mergeableState,
      ...(p.mergeStatus ? { mergeStatus: p.mergeStatus } : {}),
      prUrl: p.htmlUrl,
      runs: runs.value,
      ...optional(p),
    },
  };
}
