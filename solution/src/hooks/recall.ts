// Shared by the hooks that bring rules back: pick what this context has not seen on this channel,
// then (after the output exists) note what was shown.
import type { HookPayload } from "./io.ts";
import type { Rule } from "../store/schema.ts";
import { select, type Situation } from "../recall/select.ts";
import { contextLine } from "../recall/format.ts";
import { CONTEXT_CAP } from "./io.ts";
import { agentKey, readSession, surfacedIn, updateSession, type Channel, type Op, type SessionState } from "../state/session.ts";
import { inClaudeMd } from "../curate/report.ts";
import { countSurfaced, readStats, violationCount, type Stats } from "../state/stats.ts";

/**
 * Rules for this moment. Each channel keeps its own "already shown": a rule told in the briefing or in
 * answer to a prompt ("talk") still comes up the first time a tool is about to touch what it protects ("action").
 */
export function recall(root: string, payload: HookPayload, rules: Rule[], situation: Situation, channel: Channel, state = readSession(root, payload.session_id ?? "unknown"), stats: Stats = readStats(root)): Rule[] {
  const constraints = new Set(rules.filter((r) => r.kind === "constraint").map((r) => r.id));
  const seen = surfacedIn(state, agentKey(payload.agent_id), channel, constraints);
  // A lesson about a command comes back every time that command is about to run again.
  if (channel === "action" && situation.command) for (const r of rules) if (r.kind === "lesson" && r.scope.commands?.length) seen.delete(r.id);
  if (channel === "talk") for (const id of inClaudeMd(root, rules)) seen.add(id);
  return select(rules, situation, { limit: Infinity, exclude: seen, broken: (id) => violationCount(stats[id]), shown: (id) => stats[id]?.surfaced ?? 0 }).map((m) => m.rule);
}

/** The session change that notes these rules as shown. */
export const shownOp = (agent: string, ids: string[], channel: Channel): Op => (s) => {
  for (const id of ids) {
    if (channel === "talk") (s.surfaced[agent] ??= {})[id] = s.epoch;
    else {
      const call = s.calls[agent] ?? 0;
      const prev = (s.acted[agent] ??= {})[id];
      s.acted[agent][id] = { epoch: s.epoch, call, since: prev?.epoch === s.epoch ? (prev.since ?? prev.call) : call };
    }
  }
};

/**
 * Note that these rules were shown. Bookkeeping must never hide a rule: call this after the output is built.
 * Each write has its own try/catch; if one fails the rule is simply shown again next time.
 */
export function markShown(root: string, payload: HookPayload, ids: string[], channel: Channel, named: string[] = []): void {
  if (!ids.length && !named.length) return;
  const agent = agentKey(payload.agent_id);
  try {
    updateSession(root, payload.session_id ?? "unknown", (s) => (shownOp(agent, ids, channel)(s), namedOp(named)(s)));
  } catch {
    /* not recorded: the rule may be shown once more */
  }
  try {
    countSurfaced(root, ids);
  } catch {
    /* statistics are a nicety */
  }
}

/** The overflow line for the rules this context has not been told about yet (each held rule is named once), and those rules for namedOp. */
export function overflow(snap: SessionState, ids: string[]): { line: string; fresh: string[] } {
  const fresh = ids.filter((id) => !snap.injected.named?.includes(id));
  return { line: overflowLine(fresh), fresh };
}

/** The session change that notes rules as named in the overflow line. */
export const namedOp = (ids: string[]): Op => (s) => {
  if (ids.length) s.injected.named = [...new Set([...(s.injected.named ?? []), ...ids])].slice(-200);
};

export type Rendered = { text: string; included: string[]; left: string[] };

/** The one line that names rules held back, so they are not lost: ids first 6, the rest counted. */
export const overflowLine = (ids: string[]): string =>
  ids.length ? `+${ids.length} more rule${ids.length === 1 ? "" : "s"} ${ids.length === 1 ? "applies" : "apply"} here (${ids.slice(0, 6).join(", ")}${ids.length > 6 ? ", …" : ""}): list_rules for the text.` : "";

/**
 * Whole entries in rank order, as many as fit in budgetChars (and `max`): the first one that does not fit ends the list,
 * so a forbidding rule is never skipped for a positive one that happens to be shorter. Room is kept for the overflow line when something is left.
 */
export function renderRules(title: string, rules: Rule[], budgetChars: number, max = Infinity, line: (r: Rule) => string = contextLine): Rendered {
  const fit = (budget: number) => {
    let used = title.length;
    const n = rules.findIndex((r, i) => i >= max || (used += line(r).length + 1) > budget);
    return n < 0 ? rules.length : n;
  };
  let n = fit(budgetChars);
  if (n < rules.length) n = fit(budgetChars - 180);
  const included = rules.slice(0, n);
  return { text: included.length ? [title, ...included.map(line)].join("\n") : "", included: included.map((r) => r.id), left: rules.slice(n).map((r) => r.id) };
}

/** Room one message has for rule entries, less what else it carries. */
export const roomFor = (otherChars: number) => CONTEXT_CAP - otherChars - 40;

export function ruleBlock(title: string, rules: Rule[]): string {
  return [title, ...rules.map(contextLine)].join("\n");
}
