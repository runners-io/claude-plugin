/**
 * The pull requests the PostToolUse hook hands over (hookrequests.ts). A PR URL in a tool's output is text anyone can
 * write (a log, a README, a comment). The hook already keeps only the session's own repository; it is checked again
 * here, with the settings and the limits, and at the PR's first look: only one just opened by the signed-in login is
 * kept.
 */

import type { Snapshot } from "../events/types.ts";
import type { GitScope } from "../git.ts";
import type { HookRequest } from "../hookrequests.ts";
import { AUTO_EVENTS, type Entry } from "../subscriptions.ts";
import type { PollerContext } from "./context.ts";
import type { Part } from "./part.ts";

/**
 * A PR the hook handed over is kept only if GitHub says it was opened at most this many ms before the hook saw it.
 * Any tool output that names a PR is handed over, and only one just opened is this session's own.
 */
export const HOOK_NEW_MS = 15 * 60_000;

/** Per PR the hook handed over and not yet looked at: when the hook saw it (HOOK_NEW_MS). */
type SeenAt = Map<string, number>;

/** The hook's hand-overs. */
export interface Handovers extends Part {
  /** Takes what the hook handed over since the last pass, and watches each one the settings and limits allow. */
  take(scope: GitScope | null): void;
  /** At a handed-over PR's first look: why it is not kept, or null when it is (or when the hook did not hand it). */
  refusal(live: Entry, snap: Snapshot): Promise<string | null>;
}

function take(ctx: PollerContext, seenAt: SeenAt, req: HookRequest, scope: GitScope | null): void {
  const { subs, limits } = ctx;
  if (subs.get(req.repo, req.pr)) return; // already watched, by Claude, the branch or an earlier hand-over
  const refuse = (reason: string) => ctx.events.write("hook_refused", { repo: req.repo, pr: req.pr, reason });
  if (ctx.config.autoSubscribe === "off") {
    refuse("auto_subscribe_off");
    return;
  }
  // The session's own repository, or, when the clone is a fork, the repository it was forked from, as far as that
  // is already known (the upstream remote, or what GitHub answered when the branch's pull request was looked for).
  const sessionRepos = scope?.repo ? [scope.repo, ctx.parents.knownParent(scope)] : [];
  if (!sessionRepos.some((r) => r?.toLowerCase() === req.repo.toLowerCase())) {
    refuse("other_repo");
    return;
  }
  const all = subs.list();
  // A scope only fills the places nobody asked for: at the cap, its oldest pull request makes room for the hook's.
  const room = all.length < limits.total ? null : subs.oldestScopeEntry();
  if ((all.length >= limits.total && !room) || all.filter((x) => x.source === "hook").length >= limits.hook) {
    refuse("cap");
    return;
  }
  if (room) ctx.unsubscribe(room, "scope_cap");
  const e = subs.add({ repo: req.repo, pr: req.pr, source: "hook" });
  seenAt.set(e.key, req.at);
  ctx.events.write("subscribe", { repo: req.repo, pr: req.pr, source: "hook", events: [...AUTO_EVENTS] });
}

async function refusal(ctx: PollerContext, seenAt: SeenAt, live: Entry, snap: Snapshot): Promise<string | null> {
  if (live.source !== "hook" || live.last !== null) return null;
  const seen = seenAt.get(live.key) ?? ctx.now();
  const opened = Date.parse(snap.createdAt ?? "");
  if (snap.state !== "open" || !Number.isFinite(opened) || seen - opened > HOOK_NEW_MS) return "hook_not_new";
  // Only a PR the signed-in login opened. Not known (GitHub did not say) is not a yes.
  const me = await ctx.gh.viewerLogin();
  if (me.kind !== "ok" || !me.value || (snap.author ?? "").toLowerCase() !== me.value.toLowerCase())
    return "hook_not_mine";
  return null;
}

function forget(ctx: PollerContext, seenAt: SeenAt, watched: ReadonlySet<string>): void {
  for (const key of seenAt.keys()) if (!watched.has(key)) seenAt.delete(key);
  // A hook's hand-over time matters only while the hook's own subscription stands (Claude's subscribe outranks it).
  for (const key of seenAt.keys())
    if (!ctx.subs.list().some((e) => e.key === key && e.source === "hook")) seenAt.delete(key);
}

/** The hook's hand-overs, with none taken yet. */
export function createHandovers(ctx: PollerContext): Handovers {
  const seenAt: SeenAt = new Map();
  return {
    take: (scope) => {
      for (const req of ctx.deps.takeHookRequests?.() ?? []) take(ctx, seenAt, req, scope);
    },
    refusal: (live, snap) => refusal(ctx, seenAt, live, snap),
    forget: (watched) => forget(ctx, seenAt, watched),
    size: () => ({ hookSeenAt: seenAt.size }),
  };
}
