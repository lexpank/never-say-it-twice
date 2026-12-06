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
};

export type Expiry =
  | { type: "date"; at: string }
  | { type: "until-merged"; branch: string }
  | { type: "until-file-gone"; path: string }
  | { type: "manual" };

export type Enforce = {
  match: { tool?: string; path?: string; command?: string };
  mode: "remind" | "block";
  violations: number;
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
  supersedes?: string[];
  supersededBy?: string;
  stats: { surfaced: number; lastSurfaced?: string };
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
  if (!optStrArr(s.paths) || !optStrArr(s.tools) || !optStrArr(s.commands) || !optStrArr(s.topics)) return "bad scope";
  if (r.expires !== undefined && (!isObj(r.expires) || !isStr(r.expires.type) || !EXPIRY.includes(r.expires.type)))
    return "bad expires";
  if (!optStrArr(r.anchors) || !optStrArr(r.supersedes)) return "bad anchors/supersedes";
  if (r.enforce !== undefined) {
    const e = r.enforce;
    if (!isObj(e) || !isObj(e.match) || (e.mode !== "remind" && e.mode !== "block") || typeof e.violations !== "number")
      return "bad enforce";
  }
  if (!isObj(r.stats) || typeof r.stats.surfaced !== "number") return "bad stats";
  return null;
}

/** Fill in fields a hand-written rule may leave out, so people can add rules by hand. */
export function normalize(r: unknown): unknown {
  if (!isObj(r)) return r;
  return {
    who: "user",
    kind: "decision",
    status: "active",
    scope: {},
    ...r,
    stats: isObj(r.stats) ? r.stats : { surfaced: 0 },
  };
}

export function sortRules(rules: Rule[]): Rule[] {
  return [...rules].sort((a, b) => (a.when < b.when ? -1 : a.when > b.when ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
