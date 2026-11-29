/** The pieces the tools' definitions share: the argument schemas, and the one shape every definition takes. */
import { EVENT_KINDS } from "../state.ts";
import type { ToolDef } from "./types.ts";

/** The repository and pull request a call names. */
export const target = {
  repo: {
    type: "string",
    description: "owner/name on GitHub. Default: this session's repository (its origin remote).",
  },
  pr: {
    type: "integer",
    minimum: 1,
    description:
      "Pull request number. Default: the open pull request for the current branch; with no repo named, in a fork that is the one on the repository it was forked from, when there is one. " +
      "subscribe takes that default only for a pull request the signed-in GitHub login opened: somebody else's must be named.",
  },
} as const;

/** What a mute names: mute and unmute take the same fields. */
export const muteFields = {
  repo: { type: "string", description: "owner/name on GitHub, with pr. Default with pr: this session's repository." },
  pr: { type: "integer", minimum: 1, description: "Pull request number." },
  kinds: { type: "array", items: { type: "string", enum: [...EVENT_KINDS] }, description: "Event kinds to mute." },
  workflow: { type: "string", description: "A workflow's name, exactly as the events give it." },
} as const;

/** The scope argument of subscribe and unsubscribe. */
export const scopeArg = {
  type: "string",
  enum: ["repo"],
  description:
    "repo: the whole repository (repo, default this session's), kept for this project across restarts. Takes no pr.",
} as const;

/** A tool's definition. Every tool is read-only, so the annotations are the same for all. */
export function define(name: string, title: string, description: string, properties: Record<string, unknown>): ToolDef {
  return {
    name,
    title,
    description,
    inputSchema: { type: "object", properties, additionalProperties: false },
    annotations: { title, readOnlyHint: true, openWorldHint: true },
  };
}
