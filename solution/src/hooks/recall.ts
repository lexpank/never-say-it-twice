// Shared by the hooks that bring rules back: pick what this context has not seen on this channel,
// then (after the output exists) note what was shown.
import type { HookPayload } from "./io.ts";
import type { Rule } from "../store/schema.ts";
import { select, type Situation } from "../recall/select.ts";
import { contextLine } from "../recall/format.ts";
import { agentKey, readSession, surfacedIn, updateSession, type Channel, type Op } from "../state/session.ts";
import { inClaudeMd } from "../curate/report.ts";
import { countSurfaced } from "../state/stats.ts";

/**
 * Rules for this moment. Each channel keeps its own "already shown": a rule told in the briefing or in
 * answer to a prompt ("talk") still comes up the first time a tool is about to touch what it protects ("action").
 */
export function recall(root: string, payload: HookPayload, rules: Rule[], situation: Situation, channel: Channel, limit = 3, state = readSession(root, payload.session_id ?? "unknown")): Rule[] {
  const constraints = new Set(rules.filter((r) => r.kind === "constraint").map((r) => r.id));
  const seen = surfacedIn(state, agentKey(payload.agent_id), channel, constraints);
  // A lesson about a command comes back every time that command is about to run again.
  if (channel === "action" && situation.command) for (const r of rules) if (r.kind === "lesson" && r.scope.commands?.length) seen.delete(r.id);
  if (channel === "talk") for (const id of inClaudeMd(root, rules)) seen.add(id);
  return select(rules, situation, { limit, exclude: seen }).map((m) => m.rule);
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
export function markShown(root: string, payload: HookPayload, ids: string[], channel: Channel): void {
  if (!ids.length) return;
  const agent = agentKey(payload.agent_id);
  try {
    updateSession(root, payload.session_id ?? "unknown", shownOp(agent, ids, channel));
  } catch {
    /* not recorded: the rule may be shown once more */
  }
  try {
    countSurfaced(root, ids);
  } catch {
    /* statistics are a nicety */
  }
}

export function ruleBlock(title: string, rules: Rule[]): string {
  return [title, ...rules.map(contextLine)].join("\n");
}
