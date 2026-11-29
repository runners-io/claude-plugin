/**
 * Repository scopes (scopes.ts). For each, reads the repository's open pull requests (at most every scopeEveryMs,
 * through the shared store) and makes the scope's subscriptions match. A scope never undoes an unsubscribe, stays
 * within the session's cap, and looks at a pull request that left the open list so its merge or close is reported.
 */
import { internalError } from "../faults.ts";
import type { ChannelMessage } from "../format.ts";
import type { ApiResult } from "../github/types.ts";
import type { PollerContext } from "../poller/context.ts";
import { FRESH_MARGIN_MS } from "../poller/limits.ts";
import type { Watcher } from "../poller/part.ts";
import type { OpenPull, Scope } from "../scopes.ts";
import { AUTO_EVENTS, type Entry } from "../subscriptions.ts";

/** How many pull request numbers a scope's notice names before it says "and n more". */
const SCOPE_NAMED = 20;

const numbered = (prs: readonly number[]) =>
  prs
    .slice(0, SCOPE_NAMED)
    .map((n) => `#${n}`)
    .join(", ") + (prs.length > SCOPE_NAMED ? ` and ${prs.length - SCOPE_NAMED} more` : "");

/**
 * Said once when a scope covers more open pull requests than the session has places for, and again only after it has
 * fitted in between: which are watched, and how many are not. Numbers and the repository's name only.
 */
function scopeCapped(repo: string, held: readonly number[], leftOut: number, total: number): ChannelMessage {
  return {
    content:
      `The scope on ${repo} covers ${held.length + leftOut} open pull requests that nothing else here watches, but a session watches at most ${total} in all, ` +
      `so it holds the newest ${held.length} (${held.length ? numbered(held) : "none"}) and leaves out the ${leftOut} older. ` +
      `Nothing is pushed for those ${leftOut}: narrow the scope with involves: "mine" or "me", unsubscribe pull requests this session no longer needs, ` +
      "or call subscribe for one you need (it takes the place of the scope's oldest). list_subscriptions shows what is held; ci_status reads any pull request now. " +
      "Tell the user in one line that the scope is over the cap and how many pull requests are left out.",
    meta: { kind: "channel_scope_capped", repo, held: String(held.length), left_out: String(leftOut) },
  };
}

/**
 * Said once for a saved scope that scopes.ts narrowed on load from involves "all" to the login's own pull requests.
 * The notice says how to cover everybody's again.
 */
function scopeNarrowed(repo: string): ChannelMessage {
  return {
    content:
      `The scope on ${repo} was saved by an earlier version of this plugin, when a scope covered every open pull request unless told otherwise. ` +
      "It now covers only the pull requests the signed-in GitHub login opened: other people's pull requests are watched only when asked for. " +
      "Tell the user in one line that the scope was narrowed. " +
      `Widen it only if the user asks: call subscribe with scope: "repo", repo: "${repo}" and involves: "all" (everybody's), or involves: "me" ` +
      "(those the login opened, is assigned to or is asked to review).",
    meta: { kind: "channel_scope_narrowed", repo },
  };
}

/** Said once when GitHub does not show a scoped repository to this login: the scope holds nothing until it does. */
function scopeNotVisible(repo: string): ChannelMessage {
  return {
    content:
      `runners.io CI channel: GitHub does not show ${repo} to this GitHub login, so the scope on it holds no pull requests. ` +
      'A private repository needs a gh login with the repo scope; end the scope with unsubscribe scope: "repo" if the name is wrong. Tell the user in one line.',
    meta: { kind: "channel_scope_not_visible", repo },
  };
}

/** One scoped repository's open pull requests as last read (null before the first), and when to read again. */
interface Discovered {
  readonly pulls: readonly OpenPull[] | null;
  readonly full: boolean;
  readonly next: number;
  readonly saidCap: boolean;
  readonly saidHidden: boolean;
}

interface State {
  /** Per scoped repository: what was last read of it. */
  readonly discovered: Map<string, Discovered>;
  /** Per pull request a scope holds that left the open list: since when, in ms. */
  readonly leaving: Map<string, number>;
}

/** The watcher of repository scopes, and what the loop asks it about one pull request. */
export interface ScopeWatcher extends Watcher {
  /** Since when a pull request the scope holds has been gone from the open list, in ms; undefined when it is not. */
  leftSince(key: string): number | undefined;
}

type Failed = Exclude<ApiResult<unknown>, { kind: "ok" } | { kind: "auth" }>;

/** Ends what belongs to a scope that is no longer set: its subscriptions, its list, its holdings and its mutes. */
function endUnset(ctx: PollerContext, state: State, scoped: ReadonlySet<string>): void {
  const { subs } = ctx;
  for (const e of subs.list())
    if (e.source === "scope" && !scoped.has(e.repo.toLowerCase())) ctx.unsubscribe(e, "scope_ended");
  for (const key of state.discovered.keys()) if (!scoped.has(key)) state.discovered.delete(key);
  for (const key of subs.scopeHoldings.keys()) if (!scoped.has(key)) subs.scopeHoldings.delete(key);
  subs.mutes.endScopeMutes((repo) => !scoped.has(repo.toLowerCase()));
}

/** A list that could not be read: tried again later, and a repository never shown is said once. */
async function listFailed(ctx: PollerContext, state: State, scope: Scope, was: Discovered, r: Failed) {
  const { now } = ctx;
  const key = scope.repo.toLowerCase();
  ctx.events.write("api_error", {
    repo: scope.repo,
    result: r.kind,
    what: "scope",
    ...(r.kind === "retry" ? { reason: r.reason } : {}),
  });
  let d = { ...was, next: now() + Math.max(ctx.every.scopeEveryMs, r.kind === "retry" ? (r.afterMs ?? 0) : 0) };
  if (r.kind === "not_found" && d.pulls === null) {
    ctx.subs.scopeHoldings.set(key, {
      held: [],
      leftOut: 0,
      more: false,
      problem: "GitHub does not show this repository to this GitHub login",
    });
    if (!d.saidHidden) {
      d = { ...d, saidHidden: true };
      state.discovered.set(key, d);
      await ctx.send(scopeNotVisible(scope.repo), null);
    }
  }
  return d;
}

/** Reads a scope's open list. Null: GitHub gave no usable login, and the tick ends. */
async function readList(ctx: PollerContext, state: State, scope: Scope, was: Discovered, stretch: number) {
  const { now } = ctx;
  const { scopeEveryMs } = ctx.every;
  const r = await ctx.gh.openPulls(scope.repo, scopeEveryMs > 0 ? scopeEveryMs - FRESH_MARGIN_MS : 0);
  if (r.kind === "auth") {
    await ctx.problem(r.auth);
    return null;
  }
  const d: Discovered =
    r.kind === "ok"
      ? { ...was, pulls: r.value.pulls, full: r.value.full, next: now() + scopeEveryMs * stretch, saidHidden: false }
      : await listFailed(ctx, state, scope, was, r);
  state.discovered.set(scope.repo.toLowerCase(), d);
  return d;
}

/** The signed-in login, lower-cased, or null when GitHub does not say. */
async function viewer(ctx: PollerContext): Promise<string | null> {
  const login = await ctx.gh.viewerLogin();
  return login.kind === "ok" && login.value ? login.value.toLowerCase() : null;
}

/** Why a scope stops holding a pull request it no longer covers: `open`, whether the open list still names it. */
function whyReleased(ctx: PollerContext, e: Entry, open: boolean): string {
  if (!open) return "scope_left";
  return ctx.subs.mutes.mutesPr(e.repo, e.pr) ? "muted" : "scope_not_involved";
}

/**
 * Each subscription the scope holds that it no longer covers: one gone from the open list is looked at now, so its
 * end is reported, and any other is ended.
 */
function releaseUncovered(
  ctx: PollerContext,
  state: State,
  mine: (e: Entry) => boolean,
  covered: ReadonlySet<number>,
  open: ReadonlySet<number>,
): void {
  const { subs, now } = ctx;
  for (const e of subs.list().filter(mine)) {
    if (covered.has(e.pr)) {
      state.leaving.delete(e.key);
    } else if (!open.has(e.pr) && e.last !== null) {
      if (!state.leaving.has(e.key)) state.leaving.set(e.key, now());
      ctx.looks.lookNow(e.key);
    } else {
      ctx.unsubscribe(e, whyReleased(ctx, e, open.has(e.pr)));
    }
  }
}

/**
 * Subscribes the covered pull requests only the scope would watch, as far as the session has room, and ends those
 * past it. Returns the numbers held and how many are left out.
 */
function fit(ctx: PollerContext, scope: Scope, mine: (e: Entry) => boolean, covered: readonly OpenPull[]) {
  const { subs, limits } = ctx;
  // The pull requests only the scope would watch: one Claude, the hook or the branch already watches keeps its own
  // subscription and takes no second place.
  const unowned = covered.filter((p) => {
    const e = subs.get(scope.repo, p.number);
    return !e || e.source === "scope";
  });
  const unownedNumbers = new Set(unowned.map((p) => p.number));
  const taken = subs.list().filter((e) => !(mine(e) && unownedNumbers.has(e.pr))).length;
  const hold = unowned.slice(0, Math.max(0, limits.total - taken));
  const holdNumbers = new Set(hold.map((p) => p.number));
  for (const e of subs.list().filter(mine))
    if (unownedNumbers.has(e.pr) && !holdNumbers.has(e.pr)) ctx.unsubscribe(e, "scope_cap");
  for (const p of hold) {
    if (subs.get(scope.repo, p.number)) continue;
    subs.add({ repo: scope.repo, pr: p.number, source: "scope" });
    ctx.events.write("subscribe", { repo: scope.repo, pr: p.number, source: "scope", events: [...AUTO_EVENTS] });
  }
  return { held: hold.map((p) => p.number), leftOut: unowned.length - hold.length };
}

/** Makes the subscriptions a scope holds match its repository's open pull requests, as last read. */
async function holdScope(
  ctx: PollerContext,
  state: State,
  scope: Scope,
  d: Discovered,
  pulls: readonly OpenPull[],
): Promise<Discovered> {
  const { subs, limits } = ctx;
  const key = scope.repo.toLowerCase();
  const mine = (e: Entry) => e.source === "scope" && e.repo.toLowerCase() === key;
  // An unknown login is not a yes: nothing new is held, and what is held stays, until the login is known.
  const me = scope.involves === "all" ? null : await viewer(ctx);
  if (scope.involves !== "all" && me === null) {
    const which = scope.involves === "mine" ? "you opened" : "involve you";
    subs.scopeHoldings.set(key, {
      held: subs
        .list()
        .filter(mine)
        .map((e) => e.pr),
      leftOut: 0,
      more: d.full,
      problem: `GitHub did not say which login is signed in, so the scope could not tell which pull requests ${which}`,
    });
    return d;
  }
  const open = new Set(pulls.map((p) => p.number));
  subs.mutes.endScopeMutes((repo, pr) => repo.toLowerCase() === key && !open.has(pr));
  // `mine`: the login opened it. `me`: the list names the login for it at all. `all`: asked for by name, everybody's.
  const inScope = (p: OpenPull) =>
    scope.involves === "all" || (scope.involves === "mine" ? p.author === me : me !== null && p.involved.includes(me));
  const covered = pulls.filter((p) => inScope(p) && !subs.mutes.mutesPr(scope.repo, p.number));
  releaseUncovered(ctx, state, mine, new Set(covered.map((p) => p.number)), open);
  const { held, leftOut } = fit(ctx, scope, mine, covered);
  // `hold` is cut from `unowned` to fit the room there is: it can be neither longer than it nor than the session's
  // limit, unless this code is wrong (faults.ts). The holdings are written as they were worked out either way.
  if (leftOut < 0) internalError("scope_holdings_negative");
  if (held.length > limits.total) internalError("scope_holdings_over_cap");
  subs.scopeHoldings.set(key, { held, leftOut, more: d.full, problem: null });
  if (leftOut === 0) return { ...d, saidCap: false };
  if (d.saidCap) return d;
  ctx.events.write("scope_capped", { repo: scope.repo, held: held.length, left_out: leftOut, total: limits.total });
  await ctx.send(scopeCapped(scope.repo, held, leftOut, limits.total), null);
  return { ...d, saidCap: true };
}

async function tick(ctx: PollerContext, state: State): Promise<void> {
  const store = ctx.deps.scopes;
  if (!store) return;
  // Another session of the project may have set or ended a scope.
  store.reload();
  for (const repo of store.takeNarrowed()) {
    ctx.events.write("scope_narrowed", { repo, from: "all", to: "mine" });
    await ctx.send(scopeNarrowed(repo), null);
  }
  const scopes = store.list();
  endUnset(ctx, state, new Set(scopes.map((s) => s.repo.toLowerCase())));
  for (const scope of scopes) {
    if (ctx.signal.aborted) return;
    const key = scope.repo.toLowerCase();
    const p = ctx.pressure();
    let d: Discovered | null = state.discovered.get(key) ?? {
      pulls: null,
      full: false,
      next: 0,
      saidCap: false,
      saidHidden: false,
    };
    if (ctx.now() >= d.next && !p.pause) d = await readList(ctx, state, scope, d, p.stretch);
    if (d === null) return;
    if (d.pulls === null) continue;
    state.discovered.set(key, await holdScope(ctx, state, scope, d, d.pulls));
  }
}

/** The watcher of repository scopes. */
export function create(ctx: PollerContext): ScopeWatcher {
  const state: State = { discovered: new Map(), leaving: new Map() };
  return {
    tick: () => tick(ctx, state),
    forget: (watched) => {
      for (const key of state.leaving.keys()) if (!watched.has(key)) state.leaving.delete(key);
    },
    size: () => ({ leaving: state.leaving.size, discovered: state.discovered.size }),
    leftSince: (key) => state.leaving.get(key),
  };
}
