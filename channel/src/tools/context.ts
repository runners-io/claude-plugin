/** What every tool is handed: the session's lists, GitHub, the event log, and a reader of a pull request's state. */
import type { EventLog } from "../eventlog.ts";
import { NO_EVENT_LOG } from "../eventlog.ts";
import type { Snapshot } from "../events/types.ts";
import { ForkParents } from "../forks.ts";
import { setupText } from "../format.ts";
import type { GitScope } from "../git.ts";
import type { GitHubClient } from "../github/client.ts";
import { fetchSnapshot } from "../read-snapshot.ts";
import type { ScopeStore } from "../scopes.ts";
import type { Subscriptions } from "../subscriptions.ts";
import type { ToolDef, ToolResult } from "./types.ts";

/** What a session gives its tools. */
export interface Deps {
  readonly subs: Subscriptions;
  readonly gh: GitHubClient;
  readonly readScope: () => Promise<GitScope>;
  /** Which repository the clone was forked from (forks.ts). The poller's own is passed, so GitHub is asked once. */
  readonly parents?: ForkParents;
  /** The durable record (eventlog.ts). None by default. */
  readonly eventLog?: EventLog;
  /** False when this session was launched without the channel flag (lib/launch.mjs): nothing pushed arrives. */
  readonly liveEvents?: boolean;
  /** This project's scopes (scopes.ts). None: a scope is refused. */
  readonly scopes?: ScopeStore;
}

/** The deps with their defaults filled in, and the snapshot reader, as each tool's handler takes them. */
export interface Context {
  readonly subs: Subscriptions;
  readonly gh: GitHubClient;
  readonly readScope: () => Promise<GitScope>;
  readonly parents: ForkParents;
  /** The durable record, or one that writes nothing. */
  readonly log: EventLog;
  readonly liveEvents?: boolean;
  readonly scopes?: ScopeStore;
  /** A pull request's state read from GitHub now, or the error answer that says why it could not be read. */
  read(repo: string, pr: number): Promise<Snapshot | ToolResult>;
}

/** One tool: its definition as listed (`withScopes`: the session has a scope store), and what a call does. */
export interface Tool {
  def(withScopes: boolean): ToolDef;
  handle(args: Record<string, unknown>, context: Context): Promise<ToolResult>;
}

/** An error answer. */
export const err = (text: string): ToolResult => ({ text, isError: true });

async function readSnapshot(gh: GitHubClient, repo: string, pr: number): Promise<Snapshot | ToolResult> {
  const r = await fetchSnapshot(gh, repo, pr);
  if (r.kind === "auth") return err(setupText(r.auth));
  if (r.kind === "not_found") {
    return err(
      `GitHub has no PR #${pr} in ${repo}, or this GitHub login cannot see PR #${pr} in ${repo}. ` +
        "A private repository needs a gh login with the repo scope (gh auth refresh --scopes repo); an organisation with SSO needs the token authorised for it.",
    );
  }
  if (r.kind === "retry") return err(`GitHub did not answer (${r.reason}). Try again shortly.`);
  return r.value;
}

/** The context for one session's tools. */
export function makeContext(given: Deps): Context {
  return {
    subs: given.subs,
    gh: given.gh,
    readScope: given.readScope,
    // One memory of which repository the clone was forked from, for all the tools' calls.
    parents: given.parents ?? new ForkParents(given.gh),
    log: given.eventLog ?? NO_EVENT_LOG,
    liveEvents: given.liveEvents,
    scopes: given.scopes,
    read: (repo, pr) => readSnapshot(given.gh, repo, pr),
  };
}
