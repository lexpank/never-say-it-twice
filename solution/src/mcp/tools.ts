// MCP tools. Each returns short plain text; errors set isError.
import { load } from "../store/store.ts";
import type { Rule } from "../store/schema.ts";

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, root: string) => ToolResult;
};

export const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

export function describeScope(r: Rule): string {
  const s = r.scope;
  const parts: string[] = [];
  if (s.paths?.length) parts.push(`paths ${s.paths.join(", ")}`);
  if (s.tools?.length) parts.push(`tools ${s.tools.join(", ")}`);
  if (s.commands?.length) parts.push(`commands /${s.commands.join("/, /")}/`);
  if (s.topics?.length) parts.push(`topics ${s.topics.join(", ")}`);
  return parts.length ? parts.join("; ") : "whole project";
}

const listRules: Tool = {
  name: "list_rules",
  description:
    "List this project's remembered rules (decisions, constraints, lessons). Optionally only those that apply to a path.",
  inputSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["active", "all"], description: "active (default) or all, including expired/stale/superseded" },
      path: { type: "string", description: "Only rules whose path scope covers this project-relative path" },
    },
    additionalProperties: false,
  },
  handler(args, root) {
    const all = args.status === "all";
    let rules = load(root).rules.filter((r) => all || r.status === "active");
    const path = typeof args.path === "string" ? args.path.replace(/^\.\//, "") : undefined;
    if (path) rules = rules.filter((r) => !r.scope.paths?.length || r.scope.paths.some((g) => path.startsWith(g.replace(/\*.*$/, ""))));
    if (rules.length === 0) return text(all ? "No rules remembered for this project yet." : "No active rules.");
    const lines = rules.map((r) => {
      const meta = [`${r.who}, ${r.when.slice(0, 10)}`, describeScope(r), all && r.status !== "active" ? r.status : ""].filter(Boolean);
      return `- [${r.id}] ${r.text}${r.why ? ` (why: ${r.why})` : ""} — ${meta.join(" · ")}`;
    });
    return text(lines.join("\n"));
  },
};

export const TOOLS: Tool[] = [listRules];
