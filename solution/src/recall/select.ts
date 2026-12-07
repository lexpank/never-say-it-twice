// Which rules belong to this moment. Pure: rules + situation in, ranked matches out.
import type { Kind, Rule } from "../store/schema.ts";
import { normPath, pathsIn, tokenMatchesAny } from "./glob.ts";
import { stem, words } from "./topics.ts";
import { safeRegex, testCapped } from "../enforce/saferegex.ts";

export type Situation = {
  /** Project-relative path of the file the tool is about to touch. */
  path?: string;
  tool?: string;
  /** A Bash command about to run. */
  command?: string;
  /** The user's prompt. */
  prompt?: string;
  now?: Date;
};

export type How = "path" | "command" | "tool" | "topic";
export type Match = { rule: Rule; how: How };

export const KIND_RANK: Record<Kind, number> = { constraint: 0, decision: 1, lesson: 2, preference: 3 };
const HOW_RANK: Record<How, number> = { path: 0, command: 0, tool: 1, topic: 2 };

export function isLive(r: Rule, now: Date = new Date()): boolean {
  if (r.status !== "active") return false;
  if (r.expires?.type === "date" && Date.parse(r.expires.at) < now.getTime()) return false;
  return true;
}

/** No path, tool or command scope: applies everywhere, so it belongs in the session briefing. */
export function isProjectWide(r: Rule): boolean {
  const s = r.scope;
  return !s.paths?.length && !s.tools?.length && !s.commands?.length;
}

/** Rules not tied to a folder are about how to work in general (use pnpm, never push to main): brief them at session start. */
export const isBriefed = (r: Rule) => !r.scope.paths?.length && !r.backedBy; // a rule backed by a check is not briefed: the check carries it

function commandMatches(command: string, patterns: string[] | undefined): boolean {
  return !!patterns?.some((p) => { const re = safeRegex(p); return !!re && testCapped(re, command); });
}

/** Does this rule apply to an action (a tool about to run)? Every scope the rule names must fit. */
function actionMatch(r: Rule, s: Situation): How | null {
  const sc = r.scope;
  if (isProjectWide(r)) return null;
  let how: How | null = null;
  if (sc.paths?.length) {
    const targets = s.path ? [normPath(s.path)] : s.command ? pathsIn(s.command) : [];
    if (!targets.some((t) => tokenMatchesAny(t, sc.paths))) return null;
    how = "path";
  }
  if (sc.commands?.length) {
    if (!s.command || !commandMatches(s.command, sc.commands)) return null;
    how = how ?? "command";
  }
  // Tools narrow a rule only when nothing else does: "src/gen/**, Edit/Write" must also show on a Read of src/gen/x.ts.
  if (sc.tools?.length && !sc.paths?.length && !sc.commands?.length) {
    const t = s.tool?.toLowerCase();
    if (!t || !sc.tools.some((x) => x.toLowerCase() === t)) return null;
    how = "tool";
  }
  return how;
}

/** Does the prompt talk about this rule's subject? */
function promptMatch(r: Rule, prompt: string, promptWords: Set<string>): How | null {
  if (r.scope.paths?.length && pathsIn(prompt).some((p) => tokenMatchesAny(p, r.scope.paths))) return "path";
  if (r.scope.topics?.some((t) => promptWords.has(stem(t.toLowerCase())))) return "topic";
  return null;
}

export function select(rules: Rule[], s: Situation, opts: { limit?: number; exclude?: Set<string> } = {}): Match[] {
  const now = s.now ?? new Date();
  const promptWords = s.prompt ? words(s.prompt) : new Set<string>();
  const out: Match[] = [];
  for (const r of rules) {
    if (!isLive(r, now) || opts.exclude?.has(r.id)) continue;
    const how = s.prompt !== undefined ? promptMatch(r, s.prompt, promptWords) : actionMatch(r, s);
    if (how) out.push({ rule: r, how });
  }
  out.sort(
    (a, b) =>
      HOW_RANK[a.how] - HOW_RANK[b.how] ||
      KIND_RANK[a.rule.kind] - KIND_RANK[b.rule.kind] ||
      (a.rule.when < b.rule.when ? 1 : a.rule.when > b.rule.when ? -1 : 0),
  );
  return out.slice(0, opts.limit ?? 3);
}
