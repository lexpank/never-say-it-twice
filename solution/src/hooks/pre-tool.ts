// PreToolUse: approve our own memory tools (C2), and bring up rules for the file or command (C8).
import { context, markMetered, type Handler } from "./io.ts";
import { isOwnTool, NEEDS_APPROVAL, TOOL_PREFIX } from "./names.ts";
import { approveMode } from "../config.ts";
import type { Rule } from "../store/schema.ts";
import { load } from "../store/store.ts";
import { words } from "../recall/topics.ts";
import { isLive } from "../recall/select.ts";
import { namedOp, overflow, recall, renderRules, roomFor, ruleBlock, shownOp } from "./recall.ts";
import { agentKey, CAP_NOTE, countOp, MAX_SESSION_CHARS, readSession, updateSession, type Op, type SessionState } from "../state/session.ts";
import { readStats } from "../state/stats.ts";
import { loadRules } from "./ctx.ts";
import { relInside, relativeTo } from "../store/paths.ts";
import { join, resolve, sep } from "node:path";
import type { Action } from "../enforce/match.ts";
import { commandWrites, matchOf, unchecked } from "../enforce/match.ts";
import { EDIT_TOOLS, ENFORCE_TOOLS } from "../enforce/actions.ts";
import { mdRules } from "../enforce/mdrules.ts";
import { cleanCommand } from "../learn/failure.ts";
import { scrubClip } from "../secrets/scrub.ts";
import { pathRuleIds } from "../enforce/saves.ts";
import { GRANT_MS, blockReason, blockedBy, consumeOp, denyOp, fingerprint, holdOnce, pendingOp, stickyRules, withoutPass } from "../enforce/violations.ts";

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
    let loaded: Rule[] | undefined; // one load for the whole call
    const stored = () => (loaded ??= load(root).rules);
    const live = (id: unknown) => stored().some((r) => r.id === id && isLive(r));
    if (NEEDS_APPROVAL.has(own) || (own === "remember" && Array.isArray(replaces) && replaces.some(live))) return approval(root, payload, own, stored()); // replacing a live rule is a policy change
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
    situation = { tool: name, command: input.command, root, cwd: payload.cwd ? relativeTo(root, payload.cwd) : undefined };
    label = "this command";
  } else return;

  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);
  const action = situation;
  const count = countOp(agent, name === "Bash", action.command && cleanCommand(root, action.command)); // lets constraints come back, and failures pair up
  const write = (...ops: (Op | undefined)[]) => updateSession(root, sid, (s) => ops.forEach((o) => o?.(s)));
  const quiet = (...ops: (Op | undefined)[]) => {
    try {
      write(...ops);
    } catch {
      /* these records are a nicety */
    }
  };
  const { store, all } = loadRules(root);
  if (store.readOnly || all.length === 0) return void quiet(count);
  const snap = readSession(root, sid); // one read; the call's own count applied to it, as the write will
  count(snap);
  const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
  const stats = readStats(root);
  // A simple command too long to check can hide what a block rule forbids: with any block rule live it is denied, and no pass can cover it.
  if (action.command && unchecked(action.command) && all.some((r) => r.enforce?.mode === "block" && !r.probation && isLive(r))) {
    quiet(count);
    return deny("never-say-it-twice: this command has a part over 2 KB outside quotes, which cannot be checked against the project's blocking rules. Put long text in quotes or a file, or split the command.");
  }
  const blocked = blockedBy(all, action);
  const fp = fingerprint(action);
  const miss = withoutPass(snap, blocked, fp);
  const reasoned = (rules: Rule[]) => blockReason(root, rules, all, stats, snap.offered ?? []);
  if (miss.length) {
    // The deny stands whether or not its records are written.
    const { reason, newOffers } = reasoned(miss);
    // A lost denial record would make a later allow_once refuse: try once more with what is left of the budget.
    try {
      write(count, denyOp(root, action, fp, miss, newOffers, agent));
    } catch {
      quiet(count, denyOp(root, action, fp, miss, newOffers, agent));
    }
    return deny(reason);
  }
  const passed = blocked.map((r) => r.id);
  const sticky = stickyRules(all, action, stats).filter((r) => !passed.includes(r.id)); // a pass was the user's say-so
  // A rule broken before is shown every time, whatever this context has seen.
  const stickyIds = new Set(sticky.map((r) => r.id));
  // Over the session's budget only rules with a forbidden form speak (a break can only be counted for a rule that was shown); the plain reminders wait.
  const found = recall(root, payload, all, situation, "action", snap, stats).filter((r) => !stickyIds.has(r.id));
  const speak = snap.injected.chars >= MAX_SESSION_CHARS ? found.filter((r) => r.kind === "lesson" || matchOf(r)) : found;
  const held = found.filter((r) => !speak.includes(r)).map((r) => r.id); // the cap keeps these back: named, not marked as seen
  const first = held.length > 0 && !snap.injected.capped;
  const paused = first ? CAP_NOTE : "";
  const stickyText = sticky.length ? ruleBlock("never-say-it-twice: You broke this rule before, do not do it again:", sticky) : "";
  const shownNow = renderRules(`never-say-it-twice: project rules for ${label}:`, speak, roomFor(paused.length + stickyText.length), 3);
  const rules = speak.filter((r) => shownNow.included.includes(r.id));
  const ids = [...stickyIds, ...shownNow.included];
  const more = overflow(snap, [...shownNow.left, ...held]);
  const text = [paused, stickyText, shownNow.text, more.line].filter(Boolean).join("\n");
  const out = text ? context("PreToolUse", text) : undefined;
  const injected = out ? ((c: string) => (s: SessionState) => void ((s.injected.chars += c.length), s.injected.events++))((out.hookSpecificOutput as { additionalContext: string }).additionalContext) : undefined;
  const ops: (Op | undefined)[] = [
    pendingOp(root, payload, all, action, passed, ids),
    first ? (s) => void (s.injected.capped = true) : undefined,
    namedOp(more.fresh),
    ids.length ? (s) => { const t = (s.tally ??= {}); for (const id of ids) t[id] = (t[id] ?? 0) + 1; } : undefined,
    ids.length ? shownOp(agent, ids, "action") : undefined,
    ids.length ? (s) => {
      s.turn.shown = [...new Set([...(s.turn.shown ?? []), ...ids])].slice(-20);
      if (name === "Read") s.turn.reminded = [...new Set([...(s.turn.reminded ?? []), ...pathRuleIds(rules)])].slice(-10);
    } : undefined,
    injected,
  ];
  if (out) markMetered(out);
  if (!blocked.length) {
    quiet(count, ...ops);
    return out;
  }
  // The pass is used up in the same locked write as the rest, and counts only if that write succeeds.
  const gate: { lost?: Rule[] } = {};
  try {
    write(count, consumeOp(root, action, fp, blocked, gate, agent), (s) => gate.lost || ops.forEach((o) => o?.(s)));
  } catch {
    return deny(reasoned(blocked).reason); // no pass: the deny stands
  }
  return gate.lost ? deny(reasoned(gate.lost).reason) : out;
};

const ask = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } });

/** An exception or a policy change: the user's own click decides, in plain words, in auto mode too. */
function approval(root: string, payload: Parameters<Handler>[0], own: string, stored: Rule[]) {
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  const id = typeof input.rule_id === "string" ? input.rule_id : typeof input.id === "string" ? input.id : "";
  // resolved like the handlers do: stored rules and CLAUDE.md lines by id, or the one rule a query names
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
  const sid = payload.session_id ?? "unknown";
  const snap = readSession(root, sid); // one read for the budget and the recall, one write for everything the call records
  if (snap.injected.chars >= MAX_SESSION_CHARS) return;
  const found = recall(root, payload, [...store.rules, ...mdRules(root, store.rules)], { tool, path: dir }, "action", snap);
  if (!found.length) return;
  const shownNow = renderRules(`never-say-it-twice: project rules for ${dir}:`, found, roomFor(0), 3);
  const rules = found.filter((r) => shownNow.included.includes(r.id));
  const more = overflow(snap, shownNow.left);
  const text = [shownNow.text, more.line].filter(Boolean).join("\n");
  if (!text) return; // everything held was named before
  const out = context("PreToolUse", text);
  const ids = shownNow.included;
  try {
    updateSession(root, sid, (s) => {
      shownOp(agentKey(payload.agent_id), ids, "action")(s);
      namedOp(more.fresh)(s);
      const t = (s.tally ??= {});
      for (const id of ids) t[id] = (t[id] ?? 0) + 1;
      s.turn.reminded = [...new Set([...(s.turn.reminded ?? []), ...pathRuleIds(rules)])].slice(-10);
    });
  } catch {
    /* a save just isn't counted, and the rules may be shown once more */
  }
  return out;
}
