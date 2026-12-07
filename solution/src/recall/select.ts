// Which rules belong to this moment. Pure: rules + situation in, ranked matches out.
import type { Kind, Rule } from "../store/schema.ts";
import { normPath, pathsIn, tokenMatchesAny } from "./glob.ts";
import { stem, words } from "./topics.ts";
import { safeRegex, testCapped } from "../enforce/saferegex.ts";
import { inWithin, matchOf } from "../enforce/match.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";

export type Situation = {
  /** Project-relative path of the file the tool is about to touch. */
  path?: string;
  tool?: string;
  /** A Bash command about to run. */
  command?: string;
  /** The user's prompt. */
  prompt?: string;
  /** Paths the prompt names (see namedPaths): a rule scoped to paths is then recalled by topic only if one of them is in its scope. */
  named?: string[];
  /** The project folder: absolute paths in the prompt under it are read as project paths. */
  root?: string;
  /** The folder a command runs in, project-relative. */
  cwd?: string;
  now?: Date;
};

export type How = "path" | "command" | "tool" | "topic";
export type Match = { rule: Rule; how: How };

export const KIND_RANK: Record<Kind, number> = { constraint: 0, decision: 1, lesson: 2, preference: 3 };
// after forbidding rules (0) and lessons (1): where the rule matched
const HOW_RANK: Record<How, number> = { path: 2, command: 3, tool: 3, topic: 4 };

/** A prompt with "@src/x.ts" mentions and absolute paths inside the project written as plain project paths. */
const plain = (prompt: string, root?: string) => (root ? prompt.replaceAll(root + "/", "") : prompt).replace(/(^|[\s`(])@(?=[\w.])/g, "$1");

/** Paths a prompt names: a backticked token that looks like a path, or a token with a "/" or a file extension that exists in the project. */
export function namedPaths(root: string, text: string): string[] {
  const prompt = plain(text, root);
  const ticked = [...prompt.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]!);
  return [...new Set([...pathsIn(ticked.join(" ")), ...ticked.filter((t) => existsSync(join(root, normPath(t)))).map(normPath), ...pathsIn(prompt).filter((p) => !/[*?{[]/.test(p) && existsSync(join(root, p)))])];
}

/** Rank of a rule among those that apply: forbidding first, then lessons, then how it matched. */
export const tier = (r: Rule, how: How): number => (r.enforce?.mode === "block" || matchOf(r) ? 0 : r.kind === "lesson" ? 1 : HOW_RANK[how]);

/** Best first: tier, then times broken, then fewest times shown (what was left out last time comes first), then newest. */
export function ranked<T extends { rule: Rule; how: How }>(ms: T[], broken: (id: string) => number = () => 0, shown: (id: string) => number = () => 0): T[] {
  return ms.sort((a, b) => tier(a.rule, a.how) - tier(b.rule, b.how) || broken(b.rule.id) - broken(a.rule.id) || shown(a.rule.id) - shown(b.rule.id) || (a.rule.when < b.rule.when ? 1 : a.rule.when > b.rule.when ? -1 : 0));
}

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
export const isBriefed = (r: Rule, proven = false) => !r.scope.paths?.length && !r.scope.within?.length && !(r.backedBy && proven); // a rule backed by a proven check is not briefed: the check carries it

function commandMatches(command: string, patterns: string[] | undefined): boolean {
  return !!patterns?.some((p) => { const re = safeRegex(p); return !!re && testCapped(re, command); });
}

/** Does this rule apply to an action (a tool about to run)? Every scope the rule names must fit. */
function actionMatch(r: Rule, s: Situation): How | null {
  const sc = r.scope;
  if (isProjectWide(r) || !inWithin(r, { tool: s.tool ?? "", path: s.path, command: s.command, root: s.root, cwd: s.cwd })) return null;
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
function promptMatch(r: Rule, prompt: string, promptWords: Set<string>, named: string[] = []): How | null {
  if (r.scope.paths?.length && pathsIn(prompt).some((p) => tokenMatchesAny(p, r.scope.paths))) return "path";
  if (named.length && r.scope.paths?.length) return null; // the prompt is about other files: a shared topic word is not enough
  if (r.scope.topics?.some((t) => promptWords.has(stem(t.toLowerCase())))) return "topic";
  return null;
}

export function select(rules: Rule[], s: Situation, opts: { limit?: number; exclude?: Set<string>; broken?: (id: string) => number; shown?: (id: string) => number } = {}): Match[] {
  const now = s.now ?? new Date();
  const prompt = s.prompt === undefined ? undefined : plain(s.prompt, s.root);
  const promptWords = prompt ? words(prompt) : new Set<string>();
  const out: Match[] = [];
  for (const r of rules) {
    if (!isLive(r, now) || opts.exclude?.has(r.id)) continue;
    const how = s.prompt !== undefined ? promptMatch(r, prompt!, promptWords, s.named) : actionMatch(r, s);
    if (how) out.push({ rule: r, how });
  }
  return ranked(out, opts.broken, opts.shown).slice(0, opts.limit ?? 3);
}
