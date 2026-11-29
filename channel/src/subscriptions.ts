/**
 * What this session watches. In memory only: the channel is one process per Claude Code session, so a subscription
 * lives exactly as long as the session, and two sessions never share one.
 */
import { type EventKind, eventOf, kindsWhere } from "./events/registry.ts";
import type { Snapshot } from "./events/types.ts";
import { EVENT_KINDS } from "./state.ts";

/**
 * Who asked for a watch. `tool`: Claude's subscribe. `auto`: the current branch's PR. `hook`: the PostToolUse hook
 * (hookrequests.ts), for a PR named in a tool's output. `scope`: a scope (scopes.ts) covers it.
 */
export type Source = "tool" | "auto" | "hook" | "scope";

/** One watched pull request. */
export interface Entry {
  readonly key: string;
  readonly repo: string;
  readonly pr: number;
  readonly events: ReadonlySet<EventKind> | "all";
  readonly source: Source;
  /** The state last seen, or null before the first look. */
  last: Snapshot | null;
}

/**
 * The most pull requests one session watches. Each costs requests on the user's own GitHub budget and is a source of
 * text in the conversation.
 */
export const MAX_SUBSCRIPTIONS = 20;
/** The most of those the hook may add. */
export const MAX_HOOK_SUBSCRIPTIONS = 5;

/**
 * The kinds the branch's automatic watch leaves out unless asked for: the per-workflow ones, and a stuck job.
 * ci.run_all_done already says which workflows did not succeed. subscribe with events still gets them.
 */
export const AUTO_QUIET_KINDS: readonly EventKind[] = kindsWhere((e) => e.autoQuiet !== false).sort(
  (a, b) => Number(eventOf(a).autoQuiet) - Number(eventOf(b).autoQuiet),
);

/** What the automatic watch pushes: every kind but AUTO_QUIET_KINDS. */
export const AUTO_EVENTS: readonly EventKind[] = EVENT_KINDS.filter((k) => !AUTO_QUIET_KINDS.includes(k));

/** The most mutes one session keeps. */
export const MAX_MUTES = 50;

/**
 * What this session no longer wants to hear: a pull request (`repo` and `pr`), some kinds on every pull request,
 * both, or one workflow (its cleaned name, matched exactly). Every field given must match. In memory only.
 */
export interface Mute {
  readonly repo?: string;
  readonly pr?: number;
  readonly kinds?: ReadonlySet<EventKind>;
  readonly workflow?: string;
  /** Made by unsubscribing the branch's automatic watch: it ends when the session's branch changes. */
  readonly untilBranchChange?: boolean;
  /**
   * Made by unsubscribing a pull request while a scope covers its repository: the scope's next look at the repository
   * must not add it back. It ends when the pull request leaves the repository's open list or the scope ends.
   */
  readonly whileScoped?: boolean;
}

/** What one change is, for matching against the mutes. */
export interface Muteable {
  readonly repo: string;
  readonly pr: number;
  readonly kind: EventKind;
  /** The cleaned workflow name, or "" when the change is not about one workflow. */
  readonly workflow: string;
}

function muteKey(m: Mute): string {
  const pr = m.repo !== undefined && m.pr !== undefined ? keyOf(m.repo, m.pr) : "";
  return JSON.stringify([pr, m.kinds ? [...m.kinds].sort() : [], m.workflow ?? ""]);
}

/** This session's mutes, at most MAX_MUTES. */
export class Mutes {
  private readonly entries = new Map<string, Mute>();

  /** Adds one; "exists" when the same mute is there already, "full" at MAX_MUTES. */
  add(m: Mute): "added" | "exists" | "full" {
    const key = muteKey(m);
    if (this.entries.has(key)) return "exists";
    if (this.entries.size >= MAX_MUTES) return "full";
    this.entries.set(key, m);
    return "added";
  }

  /** Removes the mute with exactly these fields; answers whether there was one. */
  remove(m: Mute): boolean {
    return this.entries.delete(muteKey(m));
  }

  /** Removes every mute. Answers how many there were. */
  clear(): number {
    const n = this.entries.size;
    this.entries.clear();
    return n;
  }

  /** Ends the mutes that last only until the branch changes. */
  endBranchMutes(): void {
    for (const [key, m] of this.entries) if (m.untilBranchChange) this.entries.delete(key);
  }

  /** Ends the mutes an unsubscribe left under a scope (`whileScoped`) that `over` says are over. Answers how many. */
  endScopeMutes(over: (repo: string, pr: number) => boolean): number {
    let n = 0;
    for (const [key, m] of this.entries) {
      if (m.whileScoped && m.repo !== undefined && m.pr !== undefined && over(m.repo, m.pr)) {
        this.entries.delete(key);
        n++;
      }
    }
    return n;
  }

  list(): Mute[] {
    return [...this.entries.values()];
  }

  /** The first mute that holds this change back, if any. */
  matching(c: Muteable): Mute | undefined {
    for (const m of this.entries.values()) {
      if (m.repo !== undefined && m.pr !== undefined && keyOf(m.repo, m.pr) !== keyOf(c.repo, c.pr)) continue;
      if (m.kinds && !m.kinds.has(c.kind)) continue;
      if (m.workflow !== undefined && m.workflow !== c.workflow) continue;
      return m;
    }
    return undefined;
  }

  /** Whether the whole pull request is muted (a mute naming it and nothing else): the automatic watch leaves it be. */
  mutesPr(repo: string, pr: number): boolean {
    return this.entries.has(muteKey({ repo, pr }));
  }
}

/** Who outranks whom. A scope never takes a pull request from anyone else: it fills in the ones nobody asked for. */
const RANK: Record<Source, number> = { tool: 2, hook: 1, auto: 0, scope: -1 };

/** A pull request's key in every per-PR map. Repository names are case-insensitive on GitHub. */
export function keyOf(repo: string, pr: number): string {
  return `${repo.toLowerCase()}#${pr}`;
}

/** Whether a subscription asked for this kind of event. */
export function wants(entry: Entry, kind: EventKind): boolean {
  return entry.events === "all" || entry.events.has(kind);
}

/** What a scope holds now, as the poller last worked it out, for list_subscriptions. */
export interface ScopeHolding {
  readonly held: readonly number[];
  /** Open pull requests the scope covers that are not watched, because the session is at MAX_SUBSCRIPTIONS. */
  readonly leftOut: number;
  /** GitHub's list came back full: the repository may hold more open pull requests than the scope has seen. */
  readonly more: boolean;
  /** Why the scope holds nothing new just now (the repository is not shown, or the login is not known), or null. */
  readonly problem: string | null;
}

/** The pull requests this session watches, with its mutes and what each scope holds. */
export class Subscriptions {
  private readonly entries = new Map<string, Entry>();
  /** This session's mutes: held beside the subscriptions so the tools and the poller share them. */
  readonly mutes = new Mutes();
  /** Per scoped repository (lower-cased): what its scope holds. The poller writes it, list_subscriptions reads it. */
  readonly scopeHoldings = new Map<string, ScopeHolding>();

  /**
   * The pull request a scope gives up first when the session is full and a higher-ranked source wants a place: the
   * lowest-numbered, so the oldest. None when no scope holds any.
   */
  oldestScopeEntry(): Entry | undefined {
    let oldest: Entry | undefined;
    for (const e of this.entries.values()) if (e.source === "scope" && (!oldest || e.pr < oldest.pr)) oldest = e;
    return oldest;
  }

  /** Adds or replaces, never with a lower-ranked source (RANK). */
  add(input: {
    repo: string;
    pr: number;
    events?: readonly EventKind[] | "all";
    source: Source;
    last?: Snapshot | null;
  }): Entry {
    const key = keyOf(input.repo, input.pr);
    const existing = this.entries.get(key);
    if (existing && RANK[existing.source] > RANK[input.source]) return existing;
    // Only Claude's subscribe gets every kind unasked. The other sources leave out AUTO_QUIET_KINDS.
    const asked = input.events ?? (input.source === "tool" ? "all" : AUTO_EVENTS);
    const events = asked === "all" ? "all" : new Set(asked);
    const entry: Entry = {
      key,
      repo: input.repo,
      pr: input.pr,
      events,
      source: input.source,
      last: input.last ?? existing?.last ?? null,
    };
    this.entries.set(key, entry);
    return entry;
  }

  get(repo: string, pr: number): Entry | undefined {
    return this.entries.get(keyOf(repo, pr));
  }

  /** Removes one PR, every PR of a repository (no `pr`), or everything (no `repo`). Answers how many. */
  remove(repo?: string, pr?: number): number {
    let n = 0;
    for (const [key, e] of this.entries) {
      if (repo && e.repo.toLowerCase() !== repo.toLowerCase()) continue;
      if (pr !== undefined && e.pr !== pr) continue;
      this.entries.delete(key);
      n++;
    }
    return n;
  }

  list(): Entry[] {
    return [...this.entries.values()];
  }
}
