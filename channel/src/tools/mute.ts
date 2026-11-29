/** mute: in this session only, stop pushing the events that match. */
import { MAX_MUTES } from "../subscriptions.ts";
import { parseMute } from "./args.ts";
import { type Context, err } from "./context.ts";
import { define, muteFields } from "./schema.ts";
import { muteLog, muteText } from "./text.ts";
import type { ToolDef, ToolResult } from "./types.ts";

/** The tool as listed. */
export const def = (): ToolDef =>
  define(
    "mute",
    "Stop hearing some events",
    "In this session only, stop pushing events that match: a pull request (repo and pr), some kinds on every pull request (kinds), " +
      "kinds on one pull request (repo, pr and kinds), or one workflow by its name (workflow). Other sessions are not affected. " +
      `A pull request muted on its own is never watched automatically. At most ${MAX_MUTES}; they end with the session.`,
    muteFields,
  );

/** What a mute call does. */
export async function handle(args: Record<string, unknown>, ctx: Context): Promise<ToolResult> {
  const m = await parseMute(ctx, args);
  if (!m.ok) return err(m.text);
  const added = ctx.subs.mutes.add(m.mute);
  if (added === "full") {
    return err(
      `This session already has ${MAX_MUTES} mutes, the most it keeps. Call unmute for one it no longer needs (list_subscriptions shows them), then mute again.`,
    );
  }
  if (added === "exists") return { text: `Already muted: ${muteText(m.mute)}` };
  ctx.log.write("mute", { ...muteLog(m.mute), source: "tool" });
  return {
    text: `Muted in this session only: ${muteText(m.mute)} Other sessions still hear it; unmute with the same fields undoes it.`,
  };
}
