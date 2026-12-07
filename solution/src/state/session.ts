// Per-session state: which rules this context has already seen, and what the current turn signalled.
// It is per machine and short-lived, so it lives in the plugin's data folder, not in the project
// (falls back to the project's ignored state/ folder when there is no plugin data folder).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { waitBudget, withLock } from "../store/lock.ts";
import { ensureMemoryDir } from "../store/store.ts";
import { persist } from "../store/persist.ts";
import { memoryPaths } from "../store/paths.ts";

export type Signal = "strong" | "weak" | null;
/** broken: ids of rules already counted as broken in this turn (one violation per rule per turn). */
export type Turn = { signal: Signal; captured: boolean; broken: string[]; /** ids of live rules the turn's successful actions hit, for a user correction that follows (last 10) */ ran?: string[]; /** ids of live rules whose forbidden form the turn's prompt names: the user asked for it, so it is no break */ asked?: string[]; /** ids of rules this turn's tool calls showed (last 20): an affirmation next turn answers them */ shown?: string[]; /** ids of rules the turn already counted a save for */ saved?: string[]; /** ids of rules that denied a call this turn: the next call that avoids them is a save */ denied?: string[]; /** ids of path rules a Read/Glob/Grep reminder showed: no edit hitting them by turn end is a save */ reminded?: string[] };
/** What PreToolUse knew about one tool call, for its PostToolUse (keyed by tool_use_id): rules it matched that this context had seen, passes it used, rules it showed. */
/** ran: ids of the live rules it hit, so PostToolUse need not derive them again. */
/** rec: ids of seen rules whose recommended program this call used (a save if it works). */
export type Pending = { shown: string[]; passed: string[]; showing: string[]; ran?: string[]; rec?: string[]; /** the agent's tool-call count at this call's PreToolUse: an alternative must come after the deny, by this index, not by when it finished */ call?: number };
/** "talk": the briefing and prompt-time recall. "action": PreToolUse, just before a tool touches something. */
export type Channel = "talk" | "action";
/** since: the call of the first showing in this epoch, so a showing in the same call as an action is told apart from an earlier one. */
export type ActionShown = { epoch: number; call: number; since?: number };
/** A failed Bash command, as remembered for pairing with what worked next. */
export type FailedCommand = {
  /** Scrubbed. */
  command: string;
  sig: string;
  error: string;
  /** The error says how the command is to be run (not found, missing script...). */
  how: boolean;
  /** How often this signature has failed in the project, this time included. */
  count: number;
  /** Bash calls seen by PreToolUse so far. */
  call: number;
  at: string;
  resolved?: boolean;
};
/** A deny, or a failed lesson command, waiting for the alternative that would count as evidence (ids are never stored in stats beyond `of`). */
export type Alt = { id: string; rule: string; kind: "deny" | "failure"; agent: string; /** the agent's tool-call count at the deny */ call: number; /** see taskKey */ key: string; };
/** The alternative must come within this many tool calls of the deny or failure. */
export const ALT_WINDOW = 5;
export type SessionState = {
  /** Which project the session belongs to (a hash of its folder): the plugin's data folder is shared by all projects. */
  project?: string;
  epoch: number;
  /** talk channel: agentKey -> ruleId -> epoch in which it was shown */
  surfaced: Record<string, Record<string, number>>;
  /** action channel: agentKey -> ruleId -> epoch and tool-call count at the last showing */
  acted: Record<string, Record<string, ActionShown>>;
  /** agentKey -> tool calls seen by PreToolUse, for showing constraints again after a while */
  calls: Record<string, number>;
  /** agentKey -> Bash calls only, to tell how far a working command is from the failure */
  bashCalls: Record<string, number>;
  /** agentKey -> the last 10 failed Bash commands */
  failures: Record<string, FailedCommand[]>;
  /** "epoch:agent:sig" of repeated failures already pointed out in this session */
  noted: string[];
  /** ruleId -> the action (fp) last denied for it: what allow_once may let through (label: scrubbed, for the prompt; at: ms) */
  denials: Record<string, { fp: string; label: string; at: number }>;
  /** tool_use_id -> an allow_once whose PreToolUse asked the user; only its own PostToolUse turns it into a grant */
  holds: Record<string, { rule: string; fp: string; label: string; reason: string; at: number }>;
  /** ruleId -> a pass for the action with this fp, until expires (ms); used up by the first matching action */
  grants: Record<string, { fp: string; expires: number; reason: string }>;
  /** ruleId -> showings PreToolUse made that no PostToolUse has folded into the stats yet (a call that never finishes still showed its rules) */
  tally?: Record<string, number>;
  /** tool_use_id -> what its PreToolUse found; read and deleted by its PostToolUse (the last 50 are kept) */
  pending: Record<string, Pending>;
  /** action channel: agentKey -> ruleId -> epoch in which a finished tool call brought it (a parallel call has not seen it yet) */
  delivered: Record<string, Record<string, number>>;
  /** What this plugin put into the session's context (additionalContext), for the budget. */
  injected: { chars: number; events: number; /** Claude was told once that reminders are paused */ capped?: true; /** Rules the overflow line already named in this context (it resets with the context): each is named once */ named?: string[] };
  /** The last 30 Bash commands of the session, scrubbed: for a dry run of a new rule. */
  bash: string[];
  /** Rules for which a block already offered propose_check this session (once is enough). */
  offered?: string[];
  /** Denies and lesson failures awaiting a verified alternative (the last 20) */
  alts?: Alt[];
  /** Rules that denied a call and are not yet counted as denied (folded at the next PostToolUse, prompt or stop) */
  owed?: string[];
  turn: Turn;
};

/** Hooks must answer within their budget (1.5 s), so they never wait long for a lock (inside a hook the shared deadline shortens this). */
const LOCK_WAIT_MS = 800;

const MAX_AGE_MS = 14 * 24 * 3600 * 1000;

function sessionsDir(root: string): string {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  return data ? join(data, "sessions") : join(memoryPaths(root).state, "sessions");
}

const projectId = (root: string) => createHash("sha1").update(root).digest("hex").slice(0, 12);

function fileFor(root: string, sessionId: string): string {
  return join(sessionsDir(root), `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "unknown"}.json`);
}

const empty = (): SessionState => ({ epoch: 0, surfaced: {}, acted: {}, calls: {}, bashCalls: {}, failures: {}, noted: [], denials: {}, holds: {}, grants: {}, pending: {}, delivered: {}, injected: { chars: 0, events: 0 }, bash: [], turn: { signal: null, captured: false, broken: [] } });

export function readSession(root: string, sessionId: string): SessionState {
  try {
    const s = JSON.parse(readFileSync(fileFor(root, sessionId), "utf8")) as Partial<SessionState>;
    return { ...empty(), ...s, turn: { ...empty().turn, ...s.turn } };
  } catch {
    return empty();
  }
}

export function updateSession<T>(root: string, sessionId: string, fn: (s: SessionState) => T): T {
  const file = fileFor(root, sessionId);
  if (!process.env.CLAUDE_PLUGIN_DATA) ensureMemoryDir(memoryPaths(root)); // so the folder's .gitignore exists
  mkdirSync(sessionsDir(root), { recursive: true });
  return withLock(
    `${file}.lock`,
    () => {
      const s = readSession(root, sessionId);
      s.project = projectId(root);
      const value = fn(s);
      persist(root, "session", file, s);
      return value;
    },
    waitBudget(LOCK_WAIT_MS),
  );
}

/** Past this many injected characters (about 1.5K tokens) ordinary reminders stop; blocks, repeat-offender reminders and the capture nudge stay. */
export const MAX_SESSION_CHARS = 6000;
export const overBudget = (root: string, sessionId: string): boolean => readSession(root, sessionId).injected.chars >= MAX_SESSION_CHARS;

/** Said once per context when the cap holds reminders back, so Claude knows why a rule it expected is quiet. Empty after the first time. */
export const CAP_NOTE = "never-say-it-twice: reminders are paused for the rest of this context (it has used its budget). Rules that forbid something still apply.";
export function capNote(root: string, sessionId: string): string {
  try {
    const first = updateSession(root, sessionId, (s) => !s.injected.capped && ((s.injected.capped = true), true));
    return first ? CAP_NOTE : "";
  } catch {
    return "";
  }
}

/** This project's session files, newest first (sessions of other projects share the folder and are skipped). */
function projectSessions(root: string, max = Infinity): Partial<SessionState>[] {
  const dir = sessionsDir(root);
  const id = projectId(root);
  return readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => ({ n, t: statSync(join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t)
    .map((f) => JSON.parse(readFileSync(join(dir, f.n), "utf8")) as Partial<SessionState>).filter((s) => s.project === id).slice(0, max);
}

/** The latest session's injected context and the average over the last 20 sessions that injected anything. */
export function injectedStats(root: string): { latest: SessionState["injected"]; avg: number } | undefined {
  try {
    const all = projectSessions(root, 20).map((s) => ({ chars: 0, events: 0, ...s.injected }));
    const used = all.filter((x) => x.chars > 0);
    return used.length ? { latest: all[0]!, avg: used.reduce((n, x) => n + x.chars, 0) / used.length } : undefined;
  } catch {
    return undefined;
  }
}

/** The Bash commands of this project's most recently used session (the MCP server does not know which session called it). */
export function recentBash(root: string): string[] {
  try {
    return projectSessions(root, 1)[0]?.bash ?? [];
  } catch {
    return [];
  }
}

export const agentKey = (agentId: unknown) => (typeof agentId === "string" && agentId ? agentId : "main");

/** How often a constraint may come back on the action channel: after this many tool calls. */
export const RESHOW_AFTER_CALLS = 25;

/**
 * Ids already shown in this agent's current context on this channel (so not to be shown again).
 * On the action channel a constraint counts as unseen again 25 tool calls after its last showing.
 */
export function surfacedIn(s: SessionState, agent: string, channel: Channel = "talk", constraints: Set<string> = new Set()): Set<string> {
  if (channel === "talk") {
    const seen = s.surfaced[agent] ?? {};
    return new Set(Object.keys(seen).filter((id) => seen[id] === s.epoch));
  }
  const acted = s.acted[agent] ?? {};
  const now = s.calls[agent] ?? 0;
  return new Set(
    Object.keys(acted).filter((id) => acted[id]!.epoch === s.epoch && !(constraints.has(id) && now - acted[id]!.call >= RESHOW_AFTER_CALLS)),
  );
}

/** One change to the session state, applied inside updateSession; a hook collects several and writes them in one locked write. */
export type Op = (s: SessionState) => void;

/** Count one more tool call in this agent's context (and remember a Bash command for failure pairing and dry runs). */
export const countOp = (agent: string, bash = false, command?: string): Op => (s) => {
  if (bash) s.bashCalls[agent] = (s.bashCalls[agent] ?? 0) + 1;
  if (command) s.bash = [...s.bash, command].slice(-30);
  s.calls[agent] = (s.calls[agent] ?? 0) + 1;
};

/** Count one more tool call in this agent's context; returns the new count. */
export function countCall(root: string, sessionId: string, agent: string, bash = false, command?: string): number {
  return updateSession(root, sessionId, (s) => (countOp(agent, bash, command)(s), s.calls[agent]!));
}

export function cleanupSessions(root: string): void {
  const dir = sessionsDir(root);
  if (!existsSync(dir)) return;
  const now = Date.now();
  for (const name of readdirSync(dir)) {
    try {
      const p = join(dir, name);
      if (now - statSync(p).mtimeMs > MAX_AGE_MS) unlinkSync(p);
    } catch {
      /* ignore */
    }
  }
}
