// PreToolUse: approve our own memory tools (C2), and bring up rules for the file or command (C8).
import { context, type Handler } from "./io.ts";
import { isOwnTool, NEEDS_APPROVAL, TOOL_PREFIX } from "./names.ts";
import { approveMode } from "../config.ts";
import type { Rule } from "../store/schema.ts";
import { load } from "../store/store.ts";
import { words } from "../recall/topics.ts";
import { isLive } from "../recall/select.ts";
import { markShown, recall, ruleBlock } from "./recall.ts";
import { agentKey, countCall, capNote, overBudget, updateSession } from "../state/session.ts";
import { relInside, relativeTo } from "../store/paths.ts";
import { join, resolve, sep } from "node:path";
import type { Action } from "../enforce/match.ts";
import { commandWrites, matchOf } from "../enforce/match.ts";
import { EDIT_TOOLS, ENFORCE_TOOLS } from "../enforce/actions.ts";
import { mdRules } from "../enforce/mdrules.ts";
import { cleanCommand } from "../learn/failure.ts";
import { scrubClip } from "../secrets/scrub.ts";
import { pathRuleIds } from "../enforce/saves.ts";
import { GRANT_MS, denyReason, holdOnce, notePending, stickyRules } from "../enforce/violations.ts";

export { relativeTo };

const FILE_TOOLS = new Set(ENFORCE_TOOLS.filter((t) => t !== "Bash")); // what can be denied comes from the table; Glob and Grep only recall

/** The plugin's own state: .claude/memory in the project and the sessions folder of the plugin data. Claude changes it through the memory tools only. */
function isState(root: string, file: string): boolean {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  const f = file.replace(/^\$\{?CLAUDE_PLUGIN_DATA\}?(?=\/|$)/, data ?? "\0").replace(/^\$\{?CLAUDE_PROJECT_DIR\}?(?=\/|$)/, root);
  const rel = relInside(root, f);
  return (rel !== undefined && (rel === ".claude/memory" || rel.startsWith(".claude/memory/"))) || (!!data && (resolve(root, f) + sep).startsWith(join(resolve(data), "sessions") + sep));
}
const STATE_DENIED = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "never-say-it-twice: plugin state: change it through the memory tools" } };

export const preToolUse: Handler = (payload, root) => {
  const name = payload.tool_name;
  if (isOwnTool(name)) {
    const own = name.slice(TOOL_PREFIX.length);
    const replaces = (payload.tool_input as { replaces?: unknown } | undefined)?.replaces;
    const live = (id: unknown) => load(root).rules.some((r) => r.id === id && isLive(r));
    if (NEEDS_APPROVAL.has(own) || (own === "remember" && Array.isArray(replaces) && replaces.some(live))) return approval(root, payload, own); // replacing a live rule is a policy change
    if (approveMode(root) === "ask") return;
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "never-say-it-twice: its own project-memory tool",
      },
    };
  }

  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  if (name === "Glob" || name === "Grep") return searchRecall(root, payload, name, input);
  let label: string | undefined;
  let situation: Action | undefined;
  if (typeof name === "string" && FILE_TOOLS.has(name)) {
    const file = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : undefined;
    if (file && (EDIT_TOOLS as string[]).includes(name) && isState(root, file)) return STATE_DENIED;
    const path = file ? relativeTo(root, file) : undefined;
    if (!path) return;
    situation = { tool: name, path };
    label = path;
  } else if (name === "Bash" && typeof input.command === "string") {
    if (commandWrites(input.command).some((t) => isState(root, t))) return STATE_DENIED;
    situation = { tool: name, command: input.command, root };
    label = "this command";
  } else return;

  try {
    countCall(root, payload.session_id ?? "unknown", agentKey(payload.agent_id), name === "Bash", situation.command && cleanCommand(root, situation.command)); // lets constraints come back, and failures pair up
  } catch {
    /* counting is a nicety */
  }
  const store = load(root);
  if (store.readOnly) return;
  const all = [...store.rules, ...mdRules(root, store.rules)];
  if (all.length === 0) return;
  const action = situation;
  let reason: string | undefined;
  let passed: string[] = [];
  let denied: string[] = [];
  let sticky: Rule[] = [];
  try {
    ({ reason, passed, denied = [] } = denyReason(root, payload, all, action));
    if (!reason) sticky = stickyRules(root, all, action).filter((r) => !passed.includes(r.id)); // a pass was the user's say-so
  } catch {
    /* enforcing is on top of reminding: fall back to the reminder */
  }
  if (reason) {
    try {
      updateSession(root, payload.session_id ?? "unknown", (s) => {
        s.turn.denied = [...new Set([...(s.turn.denied ?? []), ...denied])].slice(-10);
      });
    } catch {
      /* a save just isn't counted */
    }
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
  }
  // A rule broken before is shown every time, whatever this context has seen.
  const stickyIds = new Set(sticky.map((r) => r.id));
  // Over the session's budget only rules with a forbidden form speak (a break can only be counted for a rule that was shown); the plain reminders wait.
  const sid = payload.session_id ?? "unknown";
  const found = recall(root, payload, all, situation, "action").filter((r) => !stickyIds.has(r.id));
  const rules = overBudget(root, sid) ? found.filter((r) => r.kind === "lesson" || matchOf(r)) : found;
  const paused = rules.length < found.length ? capNote(root, sid) : "";
  notePending(root, payload, all, action, passed, [...stickyIds, ...rules.map((r) => r.id)]);
  if (!rules.length && !sticky.length && !paused) return;
  const text = [paused,
    sticky.length ? ruleBlock("never-say-it-twice: You broke this rule before, do not do it again:", sticky) : "",
    rules.length ? ruleBlock(`never-say-it-twice: project rules for ${label}:`, rules) : "",
  ].filter(Boolean).join("\n");
  const out = context("PreToolUse", text);
  const ids = [...stickyIds, ...rules.map((r) => r.id)];
  markShown(root, payload, ids, "action");
  try {
    updateSession(root, payload.session_id ?? "unknown", (s) => {
      s.turn.shown = [...new Set([...(s.turn.shown ?? []), ...ids])].slice(-20);
      if (name === "Read") s.turn.reminded = [...new Set([...(s.turn.reminded ?? []), ...pathRuleIds(rules)])].slice(-10);
    });
  } catch {
    /* an affirmation just counts as before */
  }
  return out;
};

const ask = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } });

/** An exception or a policy change: the user's own click decides, in plain words, in auto mode too. */
function approval(root: string, payload: Parameters<Handler>[0], own: string) {
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  const id = typeof input.rule_id === "string" ? input.rule_id : typeof input.id === "string" ? input.id : "";
  // resolved like the handlers do: stored rules and CLAUDE.md lines by id, or the one rule a query names
  const stored = load(root).rules;
  const q = typeof input.query === "string" ? words(input.query) : undefined;
  const found = id ? [...stored, ...mdRules(root, stored)].filter((r) => r.id === id) : q ? stored.filter((r) => r.status === "active" && [...q].every((w) => words(`${r.text} ${r.why ?? ""}`).has(w))) : [];
  const rule = found.length === 1 ? found[0] : undefined;
  let label = "";
  let others: string[] = [];
  if (own === "allow_once") {
    const held = holdOnce(root, payload);
    if ("refuse" in held) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: held.refuse } };
    ({ label, others } = held);
  }
  const what = `rule ${id || (typeof input.query === "string" ? `matching "${input.query}"` : "?")}${rule ? ` "${rule.text.slice(0, 80)}"` : found.length > 1 ? ` (${found.length} rules match: nothing is deleted)` : ""}`;
  // what changes the rule's reach comes first and whole; only the reason is clipped
  const first = ["status", "enforce", "paths", "tools", "commands", "text", "expires"];
  const rank = (k: string) => (first.includes(k) ? first.indexOf(k) : 99);
  const changes = Object.entries(input).filter(([k]) => k !== "id").sort(([a], [b]) => rank(a) - rank(b)).map(([k, v]) => `${k}=${k === "why" ? JSON.stringify(v).slice(0, 100) : JSON.stringify(v)}`).join(", ");
  const branch = rule?.expires?.type === "until-merged" ? rule.expires.branch : undefined;
  const text = own === "update_rule" && input.merged === true && branch ? `Confirm ${branch} was merged: ${what} ends` : own === "forget" ? `Forget ${what}` : own === "remember" ? `Replace rules ${JSON.stringify(input.replaces)} with: ${String(input.text)}` : own === "allow_once" ? `Allow ONCE: \`${label}\` despite ${what} (expires in ${GRANT_MS / 60_000} min)${others.length ? `; also blocked by ${others.join(", ")}: a separate approval is needed` : ""}` : `Change ${what}: ${changes}`;
  return ask(`never-say-it-twice: ${scrubClip(text, 4000, root)}`);
}

/** Glob/Grep in a folder: recall only (never denied, counted or made sticky), for rules that hold for that folder. */
function searchRecall(root: string, payload: Parameters<Handler>[0], tool: string, input: Record<string, unknown>) {
  const dir = typeof input.path === "string" ? relativeTo(root, input.path) : undefined;
  if (!dir) return;
  const store = load(root);
  if (store.readOnly) return;
  if (overBudget(root, payload.session_id ?? "unknown")) return;
  const rules = recall(root, payload, [...store.rules, ...mdRules(root, store.rules)], { tool, path: dir }, "action");
  if (!rules.length) return;
  const out = context("PreToolUse", ruleBlock(`never-say-it-twice: project rules for ${dir}:`, rules));
  markShown(root, payload, rules.map((r) => r.id), "action");
  try {
    updateSession(root, payload.session_id ?? "unknown", (s) => {
      s.turn.reminded = [...new Set([...(s.turn.reminded ?? []), ...pathRuleIds(rules)])].slice(-10);
    });
  } catch {
    /* a save just isn't counted */
  }
  return out;
}
