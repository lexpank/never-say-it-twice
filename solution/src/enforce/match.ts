// What counts as breaking a rule: the forbidden action, derived from the rule or set explicitly (enforce.match).
import type { Rule } from "../store/schema.ts";
import { normPath, pathsIn, tokenMatchesAny } from "../recall/glob.ts";

export type Action = { tool: string; path?: string; command?: string };
type Match = NonNullable<NonNullable<Rule["enforce"]>["match"]>;

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const FORBIDS = /\b(not|never|avoid|instead of|stop using|don'?t|do not)\b/i;
// shortcut: a rough test for "this command writes or deletes", enough for rm/mv/cp/tee/sed -i/redirects/git checkout; a script that writes is missed.
const WRITES = /\b(rm|rmdir|mv|cp|tee|truncate|sed\s+-\w*i|git\s+(checkout|restore|clean|rm))\b|(?<![0-9&>])>/;

/** The forbidden action of a rule, or nothing when the rule is not enforceable (preferences, "always do X"). */
export function matchOf(r: Rule): Match | undefined {
  if (r.enforce?.match) return r.enforce.match;
  const s = r.scope;
  if (r.kind === "constraint" && s.paths?.length) return { tools: EDIT_TOOLS, paths: s.paths };
  if (s.commands?.length && (r.kind === "lesson" || FORBIDS.test(r.text))) return { commands: s.commands };
  return undefined;
}

const regex = (p: string) => {
  try {
    return new RegExp(p);
  } catch {
    return /(?!)/;
  }
};

/** Is this action the forbidden one? A command that only mentions it in echo/printf/comment lines is not. */
export function hits(r: Rule, a: Action): boolean {
  const m = matchOf(r);
  if (!m) return false;
  if (a.tool === "Bash") {
    const cmd = (a.command ?? "").split("\n").filter((l) => !/^\s*#/.test(l) && !(/^\s*(echo|printf)\b/.test(l) && !/>/.test(l.replace(/"[^"]*"|'[^']*'/g, "")))).join("\n");
    if (!cmd.trim()) return false;
    if (m.commands?.some((p) => regex(p).test(cmd))) return true;
    return !!m.paths && WRITES.test(cmd) && pathsIn(cmd).some((t) => tokenMatchesAny(t, m.paths));
  }
  if (!m.tools && !m.paths) return false;
  if (m.tools && !m.tools.some((t) => t.toLowerCase() === a.tool.toLowerCase())) return false;
  return m.paths ? !!a.path && tokenMatchesAny(normPath(a.path), m.paths) : true;
}
