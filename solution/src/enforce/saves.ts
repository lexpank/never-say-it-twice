// Evidence that a rule steered Claude, kept apart by strength (S22): reminded, denied, a verified alternative, the user's confirmation.
import type { Rule } from "../store/schema.ts";
import { readStats, updateStats } from "../state/stats.ts";
import { readSession, updateSession } from "../state/session.ts";
import { readLife } from "../store/lifestate.ts";
import { load, mutate, writeLife } from "../store/store.ts";
import { audit } from "../util/log.ts";
import { hits, matchOf, type Action } from "./match.ts";
import { mdRules, recommended } from "./mdrules.ts";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does this Bash call use the program the rule recommends, while the rule has a forbidden form that the call does not hit? */
export function usesRecommended(r: Rule, a: Action): boolean {
  if (!a.command || !matchOf(r)?.commands?.length) return false;
  const progs = recommended(r.text).filter((w) => a.command!.includes(w));
  if (!progs.length || hits(r, a)) return false;
  const re = progs.map((w) => `(?<![\\w-])${esc(w)}(?:[^\\w-]|$)`);
  return hits({ ...r, enforce: { mode: "remind", match: { commands: re } } }, a);
}

export type Kind = "reminded" | "denied" | "alternative" | "confirmed";
/** A lesson leaves probation when Y succeeded after X failed this many times, each time a verified alternative to a distinct failure. */
const LESSON_PROOF = 2;

/**
 * Record evidence per rule: reminded and denied only count; alternative (linked to the deny or failure it answers, `of`) and confirmed are kept.
 * Returns the 🛡 lines for rules whose first alternative or confirmation this session this is. A learned rule leaves probation only on a
 * confirmation, or (a lesson) after LESSON_PROOF alternatives to distinct failures. Nothing else lifts it.
 */
export function recordEvidence(root: string, sid: string, items: { rule: Rule; kind: Kind; of?: string }[], action: string): string[] {
  if (!items.length) return [];
  const at = new Date().toISOString();
  const lines: string[] = [];
  const proven: string[] = [];
  updateStats(root, (st) => {
    for (const { rule, kind, of } of items) {
      const x = (st[rule.id] ??= { surfaced: 0 });
      x[kind] = (x[kind] ?? 0) + 1;
      if (kind === "reminded" || kind === "denied") continue;
      if (!x.evidence?.some((v) => v.session === sid)) lines.push(`🛡 rule kept: ${rule.text} (${kind === "confirmed" ? "you confirmed it" : "took the allowed way after a block or failure"})`);
      x.evidence = [...(x.evidence ?? []), { at, session: sid, kind, action, ...(of ? { of } : {}) }].slice(-10);
      const distinct = new Set(x.evidence.filter((v) => v.kind === "alternative").map((v) => v.of)).size;
      if (rule.probation && (kind === "confirmed" || (rule.kind === "lesson" && distinct >= LESSON_PROOF))) proven.push(rule.id);
    }
  });
  if (proven.length) {
    try {
      mutate(root, (rules) => ({ rules: rules.map((r) => (proven.includes(r.id) ? (({ probation: _p, ...rest }) => rest)(r) : r)), value: 0 }));
    } catch {
      /* still on probation: the next piece of evidence tries again */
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
  const saves = all.reduce((n, x) => n + (x.evidence ?? []).filter((v) => v.at > from).length, 0);
  const breaks = all.reduce((n, x) => n + (x.violations ?? []).filter((v) => v.at > from).length, 0);
  if (!saves && !breaks) return [];
  writeLife(root, { ...life, summaryAt: new Date().toISOString() });
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
  return [`🛡 last session: ${[saves ? `${saves} rule${saves === 1 ? "" : "s"} kept` : "", breaks ? n(breaks, "break") : ""].filter(Boolean).join(", ")} (details: /rules score)`];
}

export const PROBATION_DAYS = 30;

/** Learned rules that did nothing for 30 days (no show, save or break since they were saved) are retired. Returns how many. */
export function decayProbation(root: string, now = Date.now()): number {
  const stats = readStats(root);
  const last = (r: Rule) => Math.max(0, ...[r.when, stats[r.id]?.lastSurfaced, ...(stats[r.id]?.evidence ?? []).map((v) => v.at), ...(stats[r.id]?.violations ?? []).map((v) => v.at)].map((d) => Date.parse(d ?? "")).filter(Number.isFinite)); // a missing date is NaN: leave it out, or every new rule looks ancient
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

/** Denies not yet counted (no later tool call came): count them now. Never throws. */
export function foldDenied(root: string, sid: string): void {
  try {
    if (!readSession(root, sid).owed?.length) return;
    let owed: string[] = [];
    updateSession(root, sid, (s) => ((owed = s.owed ?? []), delete s.owed));
    const store = load(root);
    const rules = [...store.rules, ...mdRules(root, store.rules)];
    recordEvidence(root, sid, owed.flatMap((id) => rules.filter((r) => r.id === id).map((rule) => ({ rule, kind: "denied" as const }))), "denied");
  } catch {
    /* a nicety */
  }
}
