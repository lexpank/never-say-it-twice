// Counting broken rules (state/stats.json), escalating to block (rules.json), and one-time passes (session state).
import type { HookOutput, HookPayload } from "../hooks/io.ts";
import type { Rule } from "../store/schema.ts";
import { isLive } from "../recall/select.ts";
import { load, mutate } from "../store/store.ts";
import { relativeTo } from "../store/paths.ts";
import { agentKey, readSession, updateSession, type SessionState } from "../state/session.ts";
import { readStats, updateStats, violationCount } from "../state/stats.ts";
import { cleanCommand } from "../learn/failure.ts";
import { inClaudeMd } from "../curate/report.ts";
import { audit } from "../util/log.ts";
import { hits, type Action } from "./match.ts";

/** Violations after which a rule is blocked. */
export const BLOCK_AFTER = 3;
const KEEP = 10;

export function actionOf(payload: HookPayload, root: string): Action | undefined {
  const name = payload.tool_name;
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  if (typeof name !== "string") return;
  if (name === "Bash") return typeof input.command === "string" ? { tool: name, command: input.command } : undefined;
  const file = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : undefined;
  const path = file ? relativeTo(root, file) : undefined;
  return path ? { tool: name, path } : undefined;
}

/** A pass from allow_once, recorded by the hook (the only place that knows the session). */
export function allowOnce(root: string, payload: HookPayload): void {
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  if (typeof input.rule_id !== "string" || typeof input.reason !== "string" || !input.reason.trim()) return;
  const id = input.rule_id.trim();
  const reason = input.reason.trim();
  updateSession(root, payload.session_id ?? "unknown", (s) => {
    s.once[id] = { at: new Date().toISOString(), reason };
  });
  audit(root, { event: "allow-once", rule: id, who: "user via claude", reason });
}

/** Rules this action may not do now. A pending pass is used up (and remembered, so PostToolUse does not count it). */
export function denyReason(root: string, payload: HookPayload, rules: Rule[], a: Action): string | undefined {
  const blocked = rules.filter((r) => r.enforce?.mode === "block" && isLive(r) && hits(r, a));
  if (!blocked.length) return;
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);
  const s = readSession(root, sid);
  const denied = blocked.filter((r) => !s.once[r.id]);
  const passes = blocked.filter((r) => s.once[r.id]);
  if (passes.length) {
    try {
      updateSession(root, sid, (x) => {
        for (const r of passes) {
          delete x.once[r.id];
          x.passed[`${agent}:${r.id}`] = x.calls[agent] ?? 0;
        }
      });
    } catch {
      /* the pass stays: it may be used next time */
    }
  }
  if (!denied.length) return;
  const stats = readStats(root);
  return denied
    .map((r) => {
      const n = violationCount(stats[r.id]);
      return `Blocked by a project rule${n ? ` (broken ${n}× before)` : ""}: ${r.text.replace(/[.\s]+$/, "")}.${r.why ? ` why: ${r.why}` : ""} (${r.who}, ${r.when.slice(0, 10)}). If the user explicitly wants this anyway, ask them, then call allow_once with rule_id ${r.id} and their reason.`;
    })
    .join("\n");
}

/** Rules this action matches that were broken before: their reminder comes every time. */
export function stickyRules(root: string, rules: Rule[], a: Action): Rule[] {
  const stats = readStats(root);
  return rules.filter((r) => violationCount(stats[r.id]) > 0 && isLive(r) && hits(r, a));
}

const shownBefore = (s: SessionState, agent: string, id: string, md: Set<string>) => {
  if (md.has(id) || s.surfaced[agent]?.[id] === s.epoch) return true;
  const a = s.acted[agent]?.[id];
  return !!a && a.epoch === s.epoch && (a.since ?? a.call) < (s.calls[agent] ?? 0); // a showing in this very call does not count
};

/**
 * After a tool ran: count it against each live rule it broke that this context had been shown before (and that was not passed).
 * On a failed call only a lesson's command counts: running it is the mistake. Never throws.
 */
export function recordViolations(root: string, payload: HookPayload, failed = false): HookOutput | void {
  try {
    const a = actionOf(payload, root);
    if (!a || payload.is_interrupt) return;
    const store = load(root);
    if (store.readOnly) return;
    const hit = store.rules.filter((r) => isLive(r) && (!failed || r.kind === "lesson") && hits(r, a));
    if (!hit.length) return;
    const sid = payload.session_id ?? "unknown";
    const agent = agentKey(payload.agent_id);
    const s = readSession(root, sid);
    const md = inClaudeMd(root, hit);
    const broken = hit.filter((r) => shownBefore(s, agent, r.id, md) && s.passed[`${agent}:${r.id}`] !== (s.calls[agent] ?? 0));
    if (!broken.length) return;
    const at = new Date().toISOString();
    const action = (a.command ? cleanCommand(root, a.command) : `${a.tool} ${a.path}`).slice(0, 200);
    const counts: Record<string, number> = {};
    updateStats(root, (st) => {
      for (const r of broken) {
        const x = (st[r.id] ??= { surfaced: 0 });
        const list = Array.isArray(x.violations) ? x.violations : [];
        list.push({ at, session: sid, action });
        x.violations = list.slice(-KEEP);
        counts[r.id] = x.violations.length;
      }
    });
    const lines: string[] = [];
    for (const r of broken) {
      const n = counts[r.id]!;
      if (n >= BLOCK_AFTER && r.enforce?.mode !== "block") {
        try {
          mutate(root, (rules) => {
            const x = rules.find((y) => y.id === r.id);
            if (x) x.enforce = { ...x.enforce, mode: "block" };
            return { rules, value: 0 };
          });
          audit(root, { event: "enforce-block", rule: r.id, violations: n });
          lines.push(`⛔ now blocking: ${r.text} (broken ${n}×)`);
          continue;
        } catch {
          /* still counted: it reminds until the next violation tries again */
        }
      }
      lines.push(`⚠ broke a rule: ${r.text} (${n}×)`);
    }
    return { systemMessage: lines.join("\n") };
  } catch {
    return;
  }
}
