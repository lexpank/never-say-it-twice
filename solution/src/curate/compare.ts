// Are two instructions the same, opposite, or about the same thing? Word sets only: no model calls.
// The plugin points at candidates; Claude judges them.
import { words } from "../recall/topics.ts";

export type Kind = "duplicate" | "conflict" | "related";

// Alternatives: lines naming different members of one group disagree. `subject` groups are the topic itself
// (tabs vs spaces); for the others the lines must also share a word ("for installs").
const GROUPS: { subject: boolean; members: [string, RegExp][] }[] = [
  { subject: false, members: ["npm", "pnpm", "yarn", "bun"].map((m) => [m, new RegExp(`\\b${m}\\b`, "gi")]) },
  { subject: false, members: ["jest", "vitest", "mocha"].map((m) => [m, new RegExp(`\\b${m}\\b`, "gi")]) },
  { subject: false, members: ["pytest", "unittest"].map((m) => [m, new RegExp(`\\b${m}\\b`, "gi")]) },
  { subject: false, members: ["pip", "uv", "poetry"].map((m) => [m, new RegExp(`\\b${m}\\b`, "gi")]) },
  { subject: true, members: [["tabs", /\btabs?\b/gi], ["spaces", /\bspaces?\b/gi]] },
  { subject: true, members: [["single", /\bsingle[- ]quotes?\b/gi], ["double", /\bdouble[- ]quotes?\b/gi]] },
  { subject: true, members: [["semicolons", /\bsemicolons?\b|\bsemi-colons?\b/gi]] },
  { subject: true, members: [["default", /\bdefault exports?\b/gi], ["named", /\bnamed exports?\b/gi]] },
  { subject: true, members: [["rest", /\bREST(?:ful)?\b/g], ["graphql", /\bgraphql\b/gi]] },
  { subject: true, members: [["class", /\bclass(?:-based)? components?\b/gi], ["function", /\bfunction(?:al)? components?\b/gi]] },
];

const NEG_CLAUSE = /\b(not|never|don'?t|do not|doesn'?t|avoid|no|instead of|rather than|without|stop|banned?|forbid\w*)\b/i;
const NEG_LINE = /\b(never|don'?t|do not|doesn'?t|avoid|must not|should not|shouldn'?t|mustn'?t|no|not allowed|forbidden|banned?)\b/i;
const POS_LINE = /\b(always|must|prefer|should|use|run|write|keep)\b/i;

export type Prep = {
  w: Set<string>;
  /** Content words without the alternatives' own names. */
  core: Set<string>;
  pol: "neg" | "pos" | "";
  /** Group index -> the members the line recommends and the ones it rejects ("pnpm, not npm"). */
  alt: Map<number, { pref: Set<string>; neg: Set<string> }>;
};

export function prep(text: string): Prep {
  const w = words(text);
  const core = new Set(w);
  const alt: Prep["alt"] = new Map();
  GROUPS.forEach((g, gi) => {
    for (const [name, re] of g.members) {
      for (const m of text.matchAll(re)) {
        // The words before the member in its own clause decide whether it is recommended or rejected.
        const clause = text.slice(0, m.index).split(/[,;:()]|\.\s|\bbut\b/i).pop()!;
        const e = alt.get(gi) ?? { pref: new Set<string>(), neg: new Set<string>() };
        (NEG_CLAUSE.test(clause) ? e.neg : e.pref).add(name);
        alt.set(gi, e);
        for (const x of words(m[0])) core.delete(x);
      }
    }
  });
  // "pnpm, not npm: npm breaks it" names npm twice; the rejection wins.
  for (const e of alt.values()) for (const m of e.neg) e.pref.delete(m);
  return { w, core, pol: NEG_LINE.test(text) ? "neg" : POS_LINE.test(text) ? "pos" : "", alt };
}

const count = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;
const same = (a: Set<string>, b: Set<string>) => a.size === b.size && count(a, b) === a.size;

export function compare(a: Prep, b: Prep): Kind | undefined {
  const core = count(a.core, b.core);
  let agree = false;
  let differ = false;
  for (const [gi, x] of a.alt) {
    const y = b.alt.get(gi);
    if (!y) continue;
    if (same(x.pref, y.pref) && same(x.neg, y.neg)) {
      agree = true;
      continue;
    }
    differ = true;
    // One line recommends what the other rejects: that is enough. Merely different picks must also be about the same thing.
    if (count(x.pref, y.neg) + count(y.pref, x.neg) > 0) return "conflict";
    const other = x.pref.size && y.pref.size && !count(x.pref, y.pref);
    if (other && (GROUPS[gi]!.subject || core > 0 || !a.core.size || !b.core.size)) return "conflict";
  }
  if (!agree && core >= 2 && a.pol && b.pol && a.pol !== b.pol) return "conflict";
  const shared = count(a.w, b.w);
  if (!differ) {
    const small = a.w.size <= b.w.size ? a.w : b.w;
    if (shared / (a.w.size + b.w.size - shared || 1) >= 0.75 || (small.size >= (agree ? 1 : 2) && shared === small.size)) return "duplicate";
  }
  return shared >= 2 ? "related" : undefined;
}
