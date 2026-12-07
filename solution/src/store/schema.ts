// The shape of rules.json, and validation that keeps one bad hand edit from wiping the memory.

export const STORE_VERSION = 1;

export type Who = "user" | "claude" | "failure";
export type Kind = "decision" | "constraint" | "lesson" | "preference";
export type Status = "active" | "expired" | "stale" | "superseded" | "retired";

export type Scope = {
  paths?: string[];
  tools?: string[];
  commands?: string[];
  topics?: string[];
  /** Globs a rules file's `paths:` gives a CLAUDE.md rule: it holds only for actions inside them. Not where the rule is about (paths). */
  within?: string[];
};

export type Expiry =
  | { type: "date"; at: string }
  | { type: "until-merged"; branch: string; /** default-branch sha when saved: a branch with no commits beyond it has no work yet */ base?: string }
  | { type: "until-file-gone"; path: string }
  | { type: "manual" };

// Per-use counters (how often a rule was surfaced or broken) are NOT part of a rule: they live in the
// gitignored state/ folder, so rules.json only changes when the knowledge changes.
/** match: the forbidden action. Left out, it is derived from the rule (enforce/match.ts). */
export type Enforce = {
  match?: { tools?: string[]; paths?: string[]; commands?: string[] };
  mode: "remind" | "block";
  /** Set by update_rule when the user lowered the rule to remind: it never escalates. */
  lowered?: boolean;
  /** The match was read from the text (not given): a new text reads it again. */
  derived?: boolean;
};

export type Rule = {
  id: string;
  text: string;
  why?: string;
  who: Who;
  when: string;
  session?: string;
  kind: Kind;
  scope: Scope;
  expires?: Expiry;
  anchors?: string[];
  enforce?: Enforce;
  status: Status;
  /** Set by the sweep (or a retire) when the rule stopped applying or went stale. */
  ended?: { at: string; why: string };
  supersedes?: string[];
  supersededBy?: string;
  /** A rule Claude inferred (not the user): it reminds but never blocks until confirmed, and fades if it never comes up. */
  probation?: boolean;
  /** A project file that enforces this rule outside Claude (a hook, a script, .gitignore): the rule is then not briefed. */
  backedBy?: string;
  /** A CLAUDE.md line that was promoted to this rule: it applies only while a loaded instruction line still has this hash (curate/claudemd.ts). */
  source?: { file: string; line: number; hash: string };
};

export type StoreFile = { version: number; rules: Rule[] };

const WHO: readonly string[] = ["user", "claude", "failure"];
const KIND: readonly string[] = ["decision", "constraint", "lesson", "preference"];
const STATUS: readonly string[] = ["active", "expired", "stale", "superseded", "retired"];
const EXPIRY: readonly string[] = ["date", "until-merged", "until-file-gone", "manual"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const optStrArr = (v: unknown) => v === undefined || isStrArr(v);

/** Returns null when the record is valid, otherwise what is wrong with it. */
export function ruleProblem(r: unknown): string | null {
  if (!isObj(r)) return "not an object";
  if (!isStr(r.id) || !r.id) return "missing id";
  if (!isStr(r.text) || !r.text.trim()) return "missing text";
  if (r.why !== undefined && !isStr(r.why)) return "why is not text";
  if (!isStr(r.who) || !WHO.includes(r.who)) return "bad who";
  if (!isStr(r.when) || Number.isNaN(Date.parse(r.when))) return "bad when";
  if (!isStr(r.kind) || !KIND.includes(r.kind)) return "bad kind";
  if (!isStr(r.status) || !STATUS.includes(r.status)) return "bad status";
  if (!isObj(r.scope)) return "missing scope";
  const s = r.scope;
  if (!optStrArr(s.paths) || !optStrArr(s.tools) || !optStrArr(s.commands) || !optStrArr(s.topics) || !optStrArr(s.within)) return "bad scope";
  if (r.expires !== undefined && (!isObj(r.expires) || !isStr(r.expires.type) || !EXPIRY.includes(r.expires.type)))
    return "bad expires";
  if (r.ended !== undefined && (!isObj(r.ended) || !isStr(r.ended.at) || !isStr(r.ended.why))) return "bad ended";
  if (r.backedBy !== undefined && (!isStr(r.backedBy) || !r.backedBy)) return "bad backedBy";
  if (r.source !== undefined) {
    const o = r.source;
    if (!isObj(o) || !isStr(o.file) || !o.file || o.file.length > 300 || /^(?:\/|[A-Za-z]:)/.test(o.file) || o.file.split(/[\\/]/).includes("..") || typeof o.line !== "number" || !Number.isInteger(o.line) || o.line < 1 || !isStr(o.hash) || !/^[0-9a-f]{40}$/.test(o.hash)) return "bad source";
  }
  if (r.probation !== undefined && typeof r.probation !== "boolean") return "bad probation";
  if (!optStrArr(r.anchors) || !optStrArr(r.supersedes)) return "bad anchors/supersedes";
  if (r.enforce !== undefined) {
    const e = r.enforce;
    if (!isObj(e) || (e.match !== undefined && !isObj(e.match)) || (e.mode !== "remind" && e.mode !== "block") || (e.lowered !== undefined && typeof e.lowered !== "boolean") || (e.derived !== undefined && typeof e.derived !== "boolean")) return "bad enforce";
  }
  return null;
}

/**
 * Fill in what a hand-written rule may leave out, so a person can add `{ "text": "…" }` by hand.
 * The id is derived from the text, so it stays the same across reads until the next write saves it.
 * Counters from older files (stats, enforce.violations) are dropped: they live in state/ now.
 */
export function normalize(r: unknown, fallbackWhen: string): unknown {
  if (!isObj(r)) return r;
  const { stats: _stats, ...rest } = r;
  const out: Record<string, unknown> = { who: "user", kind: "decision", status: "active", scope: {}, ...rest };
  if (!isStr(out.id) || !out.id) out.id = isStr(r.text) ? textId(r.text) : out.id;
  if (!isStr(out.when) || !out.when) out.when = fallbackWhen;
  if (isObj(out.enforce)) {
    const { violations: _v, ...enf } = out.enforce;
    out.enforce = enf;
  }
  return out;
}

const B32 = "abcdefghijkmnpqrstuvwxyz23456789";
export function textId(text: string): string {
  // FNV-1a, two rounds: a stable short id for hand-written rules. Not security-relevant.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  let s = "r_";
  for (let i = 0; i < 4; i++) s += B32[(h1 >>> (i * 5)) & 31];
  for (let i = 0; i < 4; i++) s += B32[(h2 >>> (i * 5)) & 31];
  return s;
}

export function sortRules(rules: Rule[]): Rule[] {
  return [...rules].sort((a, b) => (a.when < b.when ? -1 : a.when > b.when ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
