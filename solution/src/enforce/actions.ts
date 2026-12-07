// The one table of what a rule can enforce. Validation (remember, update_rule), matchOf, PreToolUse and the README all read it.
export const ENFORCEABLE = [
  { action: "run", tools: ["Bash"], matcher: "commands", how: "a command whose start matches a regex" },
  { action: "write", tools: ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"], matcher: "paths", how: "an edit, or a Bash rm/mv/cp/redirect/sed -i onto a matching path" },
  { action: "commit", tools: ["Bash"], matcher: "paths (tools: [])", how: "git add / git commit of a matching path" },
  { action: "read", tools: ["Read"], matcher: "paths", how: "reading a matching file" },
] as const;

/** Every tool a rule may name in enforce.match.tools. */
export const ENFORCE_TOOLS: string[] = [...new Set(ENFORCEABLE.flatMap((a) => a.tools as readonly string[]))];
/** The tools that edit a file: a path rule with no tools list means these. */
export const EDIT_TOOLS = ENFORCEABLE[1].tools.filter((t) => t !== "Bash");

export const isEnforceable = (tool: string) => ENFORCE_TOOLS.some((t) => t.toLowerCase() === tool.toLowerCase());
/** The tools of a rule's enforce.match that nothing can enforce (a hand edit: Grep, Glob, WebFetch…). */
export const notEnforceable = (tools: string[] | undefined) => (tools ?? []).filter((t) => !isEnforceable(t));

export const renderTable = () =>
  ["| Action | Tools | Matched by | What counts |", "|---|---|---|---|", ...ENFORCEABLE.map((a) => `| ${a.action} | ${a.tools.map((t) => `\`${t}\``).join(", ")} | ${a.matcher} | ${a.how} |`)].join("\n");
