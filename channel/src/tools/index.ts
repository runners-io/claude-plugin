/**
 * The channel's tools: Claude chooses, per session, which pull requests it hears about. A scope (scopes.ts) is the
 * one choice kept beyond the session: every open pull request in a repository, set once for the project.
 *
 * These are not a reply path. They read GitHub and change only this process's own lists of what to watch and what to
 * mute. Nothing here approves a tool call, sends a message anywhere, or writes to GitHub, so the channel declares no
 * `claude/channel/permission` and every tool is `readOnlyHint`.
 *
 * The six tools as one table, in the order they are listed, and the host that lists and calls them. Each tool is a
 * module of its own in this folder.
 */
import * as ciStatus from "./ci-status.ts";
import { type Deps, err, makeContext, type Tool } from "./context.ts";
import * as listSubscriptions from "./list-subscriptions.ts";
import * as mute from "./mute.ts";
import * as subscribe from "./subscribe.ts";
import type { ToolHost } from "./types.ts";
import * as unmute from "./unmute.ts";
import * as unsubscribe from "./unsubscribe.ts";

/** Every tool the channel offers. */
export const TOOL_NAMES = ["subscribe", "unsubscribe", "list_subscriptions", "ci_status", "mute", "unmute"] as const;

/** Every tool, in the order a client is shown them. */
export const TOOLS: readonly Tool[] = [subscribe, unsubscribe, listSubscriptions, ciStatus, mute, unmute];

/** The tool host for one session. */
export function makeTools(given: Deps): ToolHost {
  const context = makeContext(given);
  // With a scope store, subscribe and unsubscribe offer a scope.
  const listed = TOOLS.map((tool) => tool.def(given.scopes !== undefined));
  const handlers = new Map(TOOLS.map((tool, i) => [listed[i].name, tool.handle]));
  return {
    list: () => listed,
    async call(name, args) {
      const handle = handlers.get(name);
      return handle ? handle(args, context) : err(`unknown tool: ${name}`);
    },
  };
}
