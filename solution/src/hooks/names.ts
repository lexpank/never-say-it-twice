// The names Claude Code gives our MCP tools (verified in the S1 live test).
export const TOOL_PREFIX = "mcp__plugin_never-say-it-twice_memory__";
export const tool = (name: string) => `${TOOL_PREFIX}${name}`;
export const isOwnTool = (name: unknown): name is string => typeof name === "string" && name.startsWith(TOOL_PREFIX);
/** Own tools that never run without the user's click in Claude Code's own prompt, whatever the auto-approve setting (S17). */
export const NEEDS_APPROVAL = new Set(["allow_once", "forget", "update_rule"]);
