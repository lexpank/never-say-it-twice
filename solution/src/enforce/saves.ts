// Saves: times a rule demonstrably steered Claude (it used the recommended tool, was turned away by a deny, or was reminded and kept off).
import type { Rule } from "../store/schema.ts";
import { readStats, updateStats, type SaveHow } from "../state/stats.ts";
import { readLife } from "../store/lifestate.ts";
import { load, mutate, writeLife } from "../store/store.ts";
import { audit } from "../util/log.ts";
import { hits, matchOf, type Action } from "./match.ts";
import { recommended } from "./mdrules.ts";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does this Bash call use the program the rule recommends, while the rule has a forbidden form that the call does not hit? */
export function usesRecommended(r: Rule, a: Action): boolean {
  if (!a.command || !matchOf(r)?.commands?.length) return false;
  const progs = recommended(r.text).filter((w) => a.command!.includes(w));
  if (!progs.length || hits(r, a)) return false;
  const re = progs.map((w) => `(?<![\\w-])${esc(w)}(?:[^\\w-]|$)`);
  return hits({ ...r, enforce: { mode: "remind", match: { commands: re } } }, a);
}

/** Record one save per rule; returns the 🛡 lines for rules whose first save this session this is. */
export function recordSaves(root: string, sid: string, saves: { rule: Rule; how: SaveHow }[], action: string): string[] {
  if (!saves.length) return [];
  const at = new Date().toISOString();
  const lines: string[] = [];
  const proven: string[] = [];
  updateStats(root, (st) => {
    for (const { rule, how } of saves) {
      const x = (st[rule.id] ??= { surfaced: 0 });
      // a plain reminder is weak evidence: it is recorded for the scorecard, but it neither shows a line nor proves a learned rule
      if (how !== "reminded" && !x.saves?.some((v) => v.session === sid && v.how !== "reminded")) lines.push(`🛡 rule kept: ${rule.text} (${how === "recommended" ? "used the recommended tool" : how === "deny" ? "turned away by a block" : "reminded, left it alone"})`);
      x.saves = [...(x.saves ?? []), { at, session: sid, how, action }].slice(-10);
      x.savesTotal = (x.savesTotal ?? 0) + 1;
      if (rule.probation && x.saves.filter((v) => v.how !== "reminded").length >= 2) proven.push(rule.id);
    }
  });
  if (proven.length) {
    try {
      mutate(root, (rules) => ({ rules: rules.map((r) => (proven.includes(r.id) ? (({ probation: _p, ...rest }) => rest)(r) : r)), value: 0 })); // proved useful twice: confirmed
    } catch {
      /* still on probation: the next save tries again */
    }
  }
  return lines;
}

/** Rules that guard paths from edits: a reminder on a Read of such a path may keep Claude off them. */
export const pathRuleIds = (rules: Rule[]): string[] => rules.filter((r) => matchOf(r)?.paths?.length).map((r) => r.id);

/** One line for the user at session start: what the rules did since the last time they were told. Marks the time. */
export function sinceLast(root: string): string[] {
  const life = readLife(root);
  const from = life.summaryAt ?? "";
  const all = Object.values(readStats(root));
  const saves = all.reduce((n, x) => n + (x.saves ?? []).filter((v) => v.at > from && v.how !== "reminded").length, 0);
  const breaks = all.reduce((n, x) => n + (x.violations ?? []).filter((v) => v.at > from).length, 0);
  if (!saves && !breaks) return [];
  writeLife(root, { ...life, summaryAt: new Date().toISOString() });
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
  return [`🛡 last session: ${[saves ? n(saves, "save") : "", breaks ? n(breaks, "break") : ""].filter(Boolean).join(", ")} (details: /rules score)`];
}

export const PROBATION_DAYS = 30;

/** Learned rules that did nothing for 30 days (no show, save or break since they were saved) are retired. Returns how many. */
export function decayProbation(root: string, now = Date.now()): number {
  const stats = readStats(root);
  const last = (r: Rule) => Math.max(0, ...[r.when, stats[r.id]?.lastSurfaced, ...(stats[r.id]?.saves ?? []).map((v) => v.at), ...(stats[r.id]?.violations ?? []).map((v) => v.at)].map((d) => Date.parse(d ?? "")).filter(Number.isFinite)); // a missing date is NaN: leave it out, or every new rule looks ancient
  const old = load(root).rules.filter((r) => r.probation && r.status === "active" && now - last(r) >= PROBATION_DAYS * 86_400_000).map((r) => r.id);
  if (!old.length) return 0;
  const at = new Date(now).toISOString();
  mutate(root, (rules) => {
    for (const r of rules) if (old.includes(r.id) && r.status === "active") Object.assign(r, { status: "retired", ended: { at, why: "never came up while on probation" } });
    return { rules, value: 0 };
  });
  for (const id of old) audit(root, { event: "probation-retired", rule: id });
  return old.length;
}
