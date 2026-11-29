/** Each base branch a subscription wants news of, read at most every `baseEveryMs`; red <-> green is pushed. */

import type { EventKind } from "../events/registry.ts";
import type { BaseRunInfo } from "../github/types.ts";
import type { PollerContext } from "../poller/context.ts";
import type { Watcher } from "../poller/part.ts";
import { baseVerdict, latestPerWorkflow } from "../rules.mjs";
import type { Change } from "../state.ts";
import { type Entry, wants } from "../subscriptions.ts";

/** How long a base keeps a workflow's last run once it has left the window read, in ms. */
export const CARRY_BASE_RUN_MS = 24 * 60 * 60_000;

const BASE_KINDS: EventKind[] = ["base.red", "base.green"];

/** Per base: its verdict, when it was read, and each workflow's newest completed run so far. */
type Bases = Map<string, { red: boolean; readAt: number; runs: BaseRunInfo[] }>;

/** The open watched PRs that want news of their base, by `repo@base`. */
function targetsOf(ctx: PollerContext): Map<string, Entry[]> {
  const targets = new Map<string, Entry[]>();
  for (const e of ctx.subs.list()) {
    const base = e.last?.state === "open" ? e.last.baseRef : undefined;
    if (!base || !BASE_KINDS.some((k) => wants(e, k))) continue;
    const key = `${e.repo.toLowerCase()}@${base}`;
    (targets.get(key) ?? targets.set(key, []).get(key))?.push(e);
  }
  return targets;
}

/** One event per base and transition, naming every watched PR on it: the event is about the base, not one PR. */
async function announce(ctx: PollerContext, entries: Entry[], v: ReturnType<typeof baseVerdict>): Promise<void> {
  const kind = v.red ? "base.red" : "base.green";
  const seen = entries.filter((e) => e.last !== null);
  const wanting = seen.filter((e) => wants(e, kind));
  // A mute of one PR is not a mute of the base: said about, and naming, the PRs that want it and are not muted;
  // held back (by send) only when every one of them is.
  const heard = wanting.filter((e) => !ctx.subs.mutes.matching({ repo: e.repo, pr: e.pr, kind, workflow: "" }));
  const named = heard.length ? heard : wanting.length ? wanting : seen;
  const about = named[0];
  if (!about?.last) return;
  const prs = [...new Set(named.map((e) => e.pr))].sort((a, b) => a - b);
  const change: Change = { kind, snapshot: about.last, failing: v.failing, prs, ...(v.at ? { at: v.at } : {}) };
  await ctx.send(await ctx.message(change), change, wanting.length > 0);
}

/** Reads one base when it is due, keeps its verdict, and says a change of it. */
async function readBase(ctx: PollerContext, bases: Bases, key: string, entries: Entry[], stretch: number) {
  const { gh, now } = ctx;
  const { baseEveryMs, baseIdleMs } = ctx.every;
  const known = bases.get(key);
  const busy = entries.some((e) => ctx.looks.at.get(e.key)?.phase !== "finished");
  if (known && now() - known.readAt < (busy ? baseEveryMs : baseIdleMs) * stretch) return;
  const first = entries[0];
  const base = first.last?.baseRef as string;
  const r = await gh.baseRuns(first.repo, base, baseEveryMs);
  if (r.kind !== "ok") {
    if (r.kind === "retry")
      ctx.events.write("api_error", { repo: first.repo, base, result: "retry", reason: r.reason });
    return;
  }
  // A workflow missing from this window keeps its last run, for a day: long enough for the slowest
  // workflow on a busy main, short enough that a workflow deleted while red does not hold the base red for ever.
  const carried = (known?.runs ?? []).filter((x) => now() - Date.parse(x.created_at ?? "") < CARRY_BASE_RUN_MS);
  const runs = latestPerWorkflow([...carried, ...r.value]);
  const v = baseVerdict(runs);
  bases.set(key, { red: v.red, readAt: now(), runs });
  if (!known || known.red === v.red) return;
  await announce(ctx, entries, v);
}

async function tick(ctx: PollerContext, bases: Bases): Promise<void> {
  if (ctx.pressure().pause) return; // a base is news, not the PR's own CI: it waits for the limit to refill
  const stretch = ctx.pressure().stretch;
  const targets = targetsOf(ctx);
  for (const key of bases.keys()) if (!targets.has(key)) bases.delete(key);
  for (const [key, entries] of targets) await readBase(ctx, bases, key, entries, stretch);
}

/** The watcher of base branches. A base nobody watches any more is dropped on the next tick, so `forget` drops nothing. */
export function create(ctx: PollerContext): Watcher {
  const bases: Bases = new Map();
  return {
    tick: () => tick(ctx, bases),
    forget: () => undefined,
    size: () => ({ bases: bases.size }),
  };
}
