/** unmute: remove one of this session's mutes, or all of them. */
import { parseMute } from "./args.ts";
import { type Context, err } from "./context.ts";
import { define, muteFields } from "./schema.ts";
import { muteLog, muteText } from "./text.ts";
import type { ToolDef, ToolResult } from "./types.ts";

/** The tool as listed. */
export const def = (): ToolDef =>
  define(
    "unmute",
    "Hear muted events again",
    "Remove one mute (the same fields it was made with), or every mute (all: true).",
    {
      ...muteFields,
      all: { type: "boolean", description: "Remove every mute." },
    },
  );

/** What an unmute call does. */
export async function handle(args: Record<string, unknown>, ctx: Context): Promise<ToolResult> {
  if (args.all === true) {
    const count = ctx.subs.mutes.clear();
    ctx.log.write("unmute", { all: true, count });
    return { text: `Removed ${count} mute(s).` };
  }
  const m = await parseMute(ctx, args);
  if (!m.ok) return err(m.text);
  // An unsubscribed automatic watch's mute is the same pull request: unmute names it the same way.
  const removed = ctx.subs.mutes.remove(m.mute);
  if (!removed) return err(`No such mute: ${muteText(m.mute)} list_subscriptions shows this session's mutes.`);
  ctx.log.write("unmute", muteLog(m.mute));
  return { text: `Unmuted: ${muteText(m.mute)}` };
}
