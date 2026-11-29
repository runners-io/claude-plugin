/** list_subscriptions: the project's scopes, the pull requests this session watches, and its mutes. */
import { MAX_MUTES, MAX_SUBSCRIPTIONS } from "../subscriptions.ts";
import type { Context } from "./context.ts";
import { define } from "./schema.ts";
import { covers, label, muteText } from "./text.ts";
import type { ToolDef, ToolResult } from "./types.ts";

/** The tool as listed. With a scope store, it says it lists the scopes too. */
export const def = (withScopes: boolean): ToolDef =>
  define(
    "list_subscriptions",
    "List watched pull requests",
    `${withScopes ? "The scopes set for this project, and the" : "The"} pull requests this session is watching, which events each pushes, and this session's mutes.`,
    {},
  );

/** What a scope holds now, as the poller last worked it out. Nothing yet before its first look. */
function holding(ctx: Context, repo: string): string {
  const h = ctx.subs.scopeHoldings.get(repo.toLowerCase());
  if (!h) return "";
  if (h.problem) return `: ${h.problem}`;
  const held = h.held.length ? `holds ${h.held.length} (${h.held.map((n) => `#${n}`).join(", ")})` : "holds none";
  const left = h.leftOut
    ? `; ${h.leftOut} more open pull request(s) it covers are left out, because a session watches at most ${MAX_SUBSCRIPTIONS}`
    : "";
  const more = h.more ? "; only the newest 100 open pull requests are read" : "";
  return `: ${held}${left}${more}`;
}

/** Why a pull request is watched, when nobody asked for it by name. */
const why = (source: string) =>
  source === "auto" ? " (automatic: the current branch's PR)" : source === "scope" ? " (held by the scope)" : "";

/** What a list_subscriptions call does. */
export async function handle(_args: Record<string, unknown>, ctx: Context): Promise<ToolResult> {
  const scopes = ctx.scopes?.list() ?? [];
  const all = ctx.subs.list();
  const problem = ctx.scopes?.problem ? [ctx.scopes.problem] : [];
  const mutes = ctx.subs.mutes.list();
  const watched =
    all.length || scopes.length
      ? [
          ...scopes.map((s) => `- ${s.repo}: ${covers("", s.involves, "")} (scope)${holding(ctx, s.repo)}`),
          ...all.map((e) => `- ${e.repo} PR #${e.pr}: ${label(e.events)}${why(e.source)}`),
        ].join("\n")
      : "No subscriptions in this session.";
  const muted = mutes.length
    ? [`Muted in this session only (${mutes.length} of ${MAX_MUTES}):`, ...mutes.map((m) => `- ${muteText(m)}`)]
    : [];
  return { text: [watched, ...muted, ...problem].join("\n") };
}
