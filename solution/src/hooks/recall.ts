// Shared by the hooks that bring rules back: pick, skip what this context has seen, mark as seen.
import type { HookPayload } from "./io.ts";
import type { Rule } from "../store/schema.ts";
import { select, type Situation } from "../recall/select.ts";
import { contextLine } from "../recall/format.ts";
import { agentKey, readSession, surfacedIn, updateSession } from "../state/session.ts";
import { countSurfaced } from "../state/stats.ts";

export function recall(root: string, payload: HookPayload, rules: Rule[], situation: Situation, limit = 3): Rule[] {
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);
  const seen = surfacedIn(readSession(root, sid), agent);
  const picked = select(rules, situation, { limit, exclude: seen }).map((m) => m.rule);
  if (picked.length) markSurfaced(root, payload, picked.map((r) => r.id));
  return picked;
}

export function markSurfaced(root: string, payload: HookPayload, ids: string[]): void {
  if (!ids.length) return;
  const agent = agentKey(payload.agent_id);
  updateSession(root, payload.session_id ?? "unknown", (s) => {
    const m = (s.surfaced[agent] ??= {});
    for (const id of ids) m[id] = s.epoch;
  });
  countSurfaced(root, ids);
}

export function ruleBlock(title: string, rules: Rule[]): string {
  return [title, ...rules.map(contextLine)].join("\n");
}
