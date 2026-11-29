/** ci_status: a pull request's state, read from GitHub now. It does not subscribe. */
import { describe } from "../format.ts";
import { resolveTarget } from "./args.ts";
import { type Context, err } from "./context.ts";
import { define, target } from "./schema.ts";
import { label } from "./text.ts";
import type { ToolDef, ToolResult } from "./types.ts";

/** The tool as listed. */
export const def = (): ToolDef =>
  define(
    "ci_status",
    "Read a pull request's CI now",
    "The pull request's current CI and merge-conflict state, read from GitHub now. Does not subscribe.",
    target,
  );

/** What a ci_status call does. */
export async function handle(args: Record<string, unknown>, ctx: Context): Promise<ToolResult> {
  const t = await resolveTarget(ctx, args);
  if (!t.ok) return err(t.text);
  const snap = await ctx.read(t.repo, t.pr);
  if ("text" in snap) return snap;
  const entry = ctx.subs.get(t.repo, t.pr);
  const note = entry
    ? `This session is subscribed (${label(entry.events)}).`
    : "This session is not subscribed to it; call subscribe to have changes pushed.";
  return { text: `${describe(snap)}\n${note}` };
}
