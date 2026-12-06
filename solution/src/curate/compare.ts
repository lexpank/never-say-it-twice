// Are two instructions the same or opposite? Word sets only: no model calls. The plugin points at candidates;
// Claude judges them. Precision over recall: a miss costs a duplicate line, a false hit can delete a valid one.
import { STOP, stem } from "../recall/topics.ts";

export type Kind = "duplicate" | "conflict";

/** Content words: stemmed first, then stopwords dropped ("uses" -> "use"), "-ing" cut. No camelCase split: "TypeScript" is one word. */
export function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.replace(/['’]/g, "").toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []) {
    let s = stem(w);
    const base = s.slice(0, -3).replace(/(.)\1$/, "$1");
    if (s.length > 5 && s.endsWith("ing") && (base.length >= 4 || STOP.has(base))) s = base;
    if (!STOP.has(s) && !STOP.has(w)) out.add(s);
  }
  return out;
}

// Alternatives: lines naming different members of one group disagree. `tool` groups only count a mention that is a pick
// ("use npm", not "run `npm test`"). `subject` groups are the topic itself (tabs vs spaces); for the others the lines
// must also share a word ("for installs"). `pm` groups are the subject when both lines are about package management.
type Group = { subject?: boolean; tool?: boolean; pm?: boolean; members: [string, RegExp][] };
const m = (...names: string[]): [string, RegExp][] => names.map((n) => [n, new RegExp(`\\b${n}\\b`, "gi")]);
const GROUPS: Group[] = [
  { tool: true, pm: true, members: m("npm", "pnpm", "yarn", "bun") },
  { tool: true, subject: true, members: m("jest", "vitest", "mocha") },
  { tool: true, members: m("pytest", "unittest") },
  { tool: true, members: m("pip", "uv", "poetry") },
  { subject: true, members: [["tabs", /\btabs\b|\bindent\w* with (?:a )?tabs?\b/gi], ["spaces", /\bspaces?\b(?! in (?:file|folder|path|name))/gi]] },
  { subject: true, members: [["single", /\bsingle[- ]quotes?\b/gi], ["double", /\bdouble[- ]quotes?\b/gi]] },
  { subject: true, members: [["semicolons", /\bsemicolons?\b|\bsemi-colons?\b/gi]] },
  { subject: true, members: [["default", /\bdefault exports?\b/gi], ["named", /\bnamed exports?\b/gi]] },
  { subject: true, members: [["class", /\bclass(?:-based)? components?\b/gi], ["function", /\bfunction(?:al)? components?\b/gi]] },
];

export const NEG_LINE = /\b(never|don'?t|do not|doesn'?t|avoid|must not|should not|shouldn'?t|mustn'?t|no|not allowed|forbidden|banned?)\b/i;
const NEG_CLAUSE = /\b(not|never|don'?t|do not|doesn'?t|avoid|no|instead of|rather than|without|stop|banned?|forbid\w*)\b/i;
const POS_LINE = /\b(always|must|prefer|should|use|run|write|keep)\b/i;
const PICK = /\b(use|using|install\w*|switch\w*|moved?|migrat\w*|package manag\w*|dependenc\w*|deps|workspace|with|via|instead|prefer\w*|not|never|don'?t)\b/i;
const CHOOSE = /\b(?:use|using|used|install\w*|with|via|switch\w*|migrat\w*)\b/i;
const ONLY_NEG = /^\W*(?:and |but )?(?:not|no|instead of|rather than)\W*$/i;
const BAD = /^\s*(?:breaks?|broke|is broken|are broken|fails?|is deprecated|no longer)\b/i; // "npm breaks the workspace"
const FROM = /\b(?:switch\w*|moved?|migrat\w*) from\s*$/i; // "we switched from npm"
const PM_TOPIC = /\b(install\w*|package manag\w*|dependenc\w*|deps|workspace|monorepo)\b/i;
const PUBLISH = /\b(registry|publish\w*)\b/i;

export type Prep = {
  w: Set<string>;
  /** Content words without the alternatives' own names. */
  core: Set<string>;
  pol: "neg" | "pos" | "";
  nums: string;
  /** About package management (and not about a registry or publishing). */
  pm: boolean;
  /** Group index -> the members the line recommends and the ones it rejects ("pnpm, not npm"). */
  alt: Map<number, { pref: Set<string>; neg: Set<string> }>;
};

/** `why` only adds to the alternatives ("npm breaks the workspace"); the words and polarity come from the text. */
export function prep(text: string, why = ""): Prep {
  const w = words(text);
  const core = new Set(w);
  const alt: Prep["alt"] = new Map();
  const all = why ? `${text}; ${why}` : text;
  GROUPS.forEach((g, gi) => {
    for (const [name, re] of g.members) {
      for (const hit of all.matchAll(re)) {
        for (const x of words(hit[0])) core.delete(x);
        // The words before the member in its own clause decide whether it is recommended or rejected.
        const clause = all.slice(0, hit.index).split(/[,;:()]|\.\s|\bbut\b/i).pop()!;
        let side: "pref" | "neg" | undefined = "pref";
        if (g.tool && !PICK.test(all)) side = undefined;
        else if (BAD.test(all.slice(hit.index + hit[0].length)) || FROM.test(clause)) side = "neg";
        else if (NEG_CLAUSE.test(clause)) side = !g.tool || CHOOSE.test(clause) || ONLY_NEG.test(clause) ? "neg" : undefined;
        if (!side) continue;
        const e = alt.get(gi) ?? { pref: new Set<string>(), neg: new Set<string>() };
        (side === "neg" ? e.neg : e.pref).add(name);
        alt.set(gi, e);
      }
    }
  });
  // "pnpm, not npm: npm breaks it" names npm twice; the rejection wins.
  for (const e of alt.values()) for (const n of e.neg) e.pref.delete(n);
  return { w, core, pol: NEG_LINE.test(text) ? "neg" : POS_LINE.test(text) ? "pos" : "", nums: (text.match(/\d+/g) ?? []).join(","), pm: PM_TOPIC.test(all) && !PUBLISH.test(all), alt };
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
    const g = GROUPS[gi]!;
    const other = x.pref.size && y.pref.size && !count(x.pref, y.pref);
    if (other && (g.subject || (g.pm && a.pm && b.pm) || core > 0 || !a.core.size || !b.core.size)) return "conflict";
  }
  // Opposite polarity: three shared content words, or the same two. Anything less is too weak to call.
  if (!agree && a.pol && b.pol && a.pol !== b.pol && (core >= 3 || (core >= 2 && same(a.core, b.core)))) return "conflict";
  if (!differ && a.pol === b.pol && a.nums === b.nums) {
    const shared = count(a.w, b.w);
    const small = a.core.size <= b.core.size ? a.core : b.core;
    // "Use pnpm, not npm" is covered by "Use pnpm, not npm: npm breaks the workspace": same pick, one line's words all inside the other's.
    const [lo, hi] = a.w.size <= b.w.size ? [a.w, b.w] : [b.w, a.w];
    if (agree && small.size === 0 && lo.size >= 2 && count(lo, hi) === lo.size) return "duplicate";
    if ((small.size >= 3 && count(a.core, b.core) === small.size) || (shared >= 2 && shared / (a.w.size + b.w.size - shared) >= 0.75)) return "duplicate";
  }
  return undefined;
}
