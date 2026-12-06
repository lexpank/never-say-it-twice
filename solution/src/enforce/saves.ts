// Saves: times a rule demonstrably steered Claude (it used the recommended tool, was turned away by a deny, or was reminded and kept off).
import type { Rule } from "../store/schema.ts";
import { readStats, updateStats, type SaveHow } from "../state/stats.ts";
import { readLife } from "../store/lifestate.ts";
import { writeLife } from "../store/store.ts";
import { hits, matchOf, type Action } from "./match.ts";
import { recommended } from "./mdrules.ts";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does this Bash call use the program the rule recommends, while the rule has a forbidden form that the call does not hit? */
export function usesRecommended(r: Rule, a: Action): boolean {
  if (!a.command || !matchOf(r)?.commands?.length) return false;
  const progs = recommended(r.text).filter((w) => a.command!.includes(w));
  if (!progs.length || hits(r, a)) return false;
  const re = progs.map((w) => `(?<![\\w-])${esc(w)}(?![\\w-])`);
  return hits({ ...r, enforce: { mode: "remind", match: { commands: re } } }, a);
}

/** Record one save per rule; returns the 🛡 lines for rules whose first save this session this is. */
export function recordSaves(root: string, sid: string, saves: { rule: Rule; how: SaveHow }[], action: string): string[] {
  if (!saves.length) return [];
  const at = new Date().toISOString();
  const lines: string[] = [];
  updateStats(root, (st) => {
    for (const { rule, how } of saves) {
      const x = (st[rule.id] ??= { surfaced: 0 });
      if (!x.saves?.some((v) => v.session === sid)) lines.push(`🛡 rule kept: ${rule.text} (${how === "recommended" ? "used the recommended tool" : how === "deny" ? "turned away by a block" : "reminded, left it alone"})`);
      x.saves = [...(x.saves ?? []), { at, session: sid, how, action }].slice(-10);
      x.savesTotal = (x.savesTotal ?? 0) + 1;
    }
  });
  return lines;
}

/** Rules that guard paths from edits: a reminder on a Read of such a path may keep Claude off them. */
export const pathRuleIds = (rules: Rule[]): string[] => rules.filter((r) => matchOf(r)?.paths?.length).map((r) => r.id);

/** One line for the user at session start: what the rules did since the last time they were told. Marks the time. */
export function sinceLast(root: string): string[] {
  const life = readLife(root);
  const from = life.summaryAt ?? "";
  const all = Object.values(readStats(root));
  const saves = all.reduce((n, x) => n + (x.saves ?? []).filter((v) => v.at > from).length, 0);
  const breaks = all.reduce((n, x) => n + (x.violations ?? []).filter((v) => v.at > from).length, 0);
  if (!saves && !breaks) return [];
  writeLife(root, { ...life, summaryAt: new Date().toISOString() });
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
  return [`🛡 last session: ${[saves ? n(saves, "save") : "", breaks ? n(breaks, "break") : ""].filter(Boolean).join(", ")} (details: /rules score)`];
}
