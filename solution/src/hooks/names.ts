// The names Claude Code gives our MCP tools (verified in the S1 live test).
export const TOOL_PREFIX = "mcp__plugin_never-say-it-twice_memory__";
export const tool = (name: string) => `${TOOL_PREFIX}${name}`;
export const isOwnTool = (name: unknown): name is string => typeof name === "string" && name.startsWith(TOOL_PREFIX);
