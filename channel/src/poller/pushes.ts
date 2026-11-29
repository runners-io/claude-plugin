/**
 * The session's own push. `git push` moves origin/<branch> in the clone, from the session's folder or any git
 * worktree of it. One local git read a pass tells which watched PR's ref moved, and that PR alone is looked at now
 * and every pass for OWN_PUSH_FAST_MS. The first reading of each ref is a baseline.
 */
import { OWN_PUSH_FAST_MS } from "../cadence.ts";
import type { GitScope } from "../git.ts";
import type { Entry } from "../subscriptions.ts";
import type { PollerContext } from "./context.ts";
import type { Part } from "./part.ts";

/**
 * Per watched PR in the folder's repository: the clone's `origin/<headRef>` at the last pass (git.ts `readPushed`,
 * and `pushed` for the folder's own branch), to tell the session's own push from any worktree of the clone.
 */
type LastPushed = Map<string, string | null>;

/** The watch for the session's own pushes. */
export interface Pushes extends Part {
  /** One pass, on the folder's scope as just read: never a GitHub request. */
  tick(scope: GitScope | null): Promise<void>;
}

/**
 * The open watched PRs whose head is in the folder's repository. A fork's pull request on another repository has its
 * head here too: `git push` to origin is a push to it.
 */
function openHere(ctx: PollerContext, repo: string): Entry[] {
  return ctx.subs
    .list()
    .filter(
      (e) =>
        (e.repo.toLowerCase() === repo || e.last?.headRepo?.toLowerCase() === repo) &&
        e.last?.state === "open" &&
        e.last.headRef,
    );
}

/**
 * Where the clone has `origin/<headRef>`: the folder's own branch as readScope read it this pass, any other branch
 * as readPushed did. undefined: no reading this pass (git did not answer, or nothing reads it), which leaves the
 * baseline as it was.
 */
function reading(
  scope: GitScope,
  refs: ReadonlyMap<string, string | null> | null,
  headRef: string,
): string | null | undefined {
  if (scope.branch === headRef && scope.pushed !== undefined) return scope.pushed;
  return refs?.has(headRef) ? (refs.get(headRef) ?? null) : undefined;
}

/** Keeps one PR's reading. A ref that moved since the last one is the session's own push: the PR is looked at now. */
function notePushed(ctx: PollerContext, lastPushed: LastPushed, key: string, sha: string | null, t: number): void {
  const was = lastPushed.get(key);
  if (was !== undefined && sha && sha !== was) {
    ctx.looks.fastUntil.set(key, t + OWN_PUSH_FAST_MS);
    const look = ctx.looks.at.get(key);
    if (look) look.next = t;
  }
  lastPushed.set(key, sha);
}

async function tick(ctx: PollerContext, lastPushed: LastPushed, scope: GitScope | null): Promise<void> {
  if (!scope?.repo) return;
  const { fastUntil } = ctx.looks;
  const t = ctx.now();
  for (const [key, until] of fastUntil) if (until <= t) fastUntil.delete(key);
  const open = openHere(ctx, scope.repo.toLowerCase());
  const refs =
    ctx.deps.readPushed && open.length > 0
      ? await ctx.deps.readPushed([...new Set(open.map((e) => e.last?.headRef ?? ""))])
      : null;
  const seen = new Set<string>();
  for (const e of open) {
    seen.add(e.key);
    const sha = reading(scope, refs, e.last?.headRef ?? "");
    if (sha !== undefined) notePushed(ctx, lastPushed, e.key, sha, t);
  }
  // A PR no longer watched, closed or in another repository loses its baseline: watched again, its first reading
  // is a baseline again.
  for (const key of lastPushed.keys()) if (!seen.has(key)) lastPushed.delete(key);
}

/** The watch for the session's own pushes. Each tick drops the baselines no longer needed, so `forget` drops nothing. */
export function createPushes(ctx: PollerContext): Pushes {
  const lastPushed: LastPushed = new Map();
  return {
    tick: (scope) => tick(ctx, lastPushed, scope),
    forget: () => undefined,
    size: () => ({ lastPushed: lastPushed.size }),
  };
}
