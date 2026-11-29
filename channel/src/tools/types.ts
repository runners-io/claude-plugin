/** The shapes the MCP server and the tool modules share. */

/** One tool as the MCP server lists it. Every tool is read-only: none writes to GitHub. */
export interface ToolDef {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: { type: "object"; properties: Record<string, unknown>; additionalProperties: false };
  readonly annotations: { title: string; readOnlyHint: true; openWorldHint: true };
}

/** A tool's answer: plain text, and whether it is an error. */
export interface ToolResult {
  readonly text: string;
  readonly isError?: boolean;
}

/** The tools as the MCP server uses them: the list, and one call by name. */
export interface ToolHost {
  list(): ToolDef[];
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}
