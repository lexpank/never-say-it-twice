// Per-session state: which rules this context has already seen, and what the current turn signalled.
// It is per machine and short-lived, so it lives in the plugin's data folder, not in the project
// (falls back to the project's ignored state/ folder when there is no plugin data folder).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "../store/lock.ts";
import { atomicWrite } from "../store/store.ts";
import { memoryPaths } from "../store/paths.ts";
import { contextFor, scrubDeep } from "../secrets/scrub.ts";

export type Signal = "strong" | "weak" | null;
export type Turn = { signal: Signal; snippet?: string; captured: boolean };
export type SessionState = {
  epoch: number;
  /** agentKey -> ruleId -> epoch in which it was shown */
  surfaced: Record<string, Record<string, number>>;
  turn: Turn;
};

const MAX_AGE_MS = 14 * 24 * 3600 * 1000;

function sessionsDir(root: string): string {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  return data ? join(data, "sessions") : join(memoryPaths(root).state, "sessions");
}

function fileFor(root: string, sessionId: string): string {
  return join(sessionsDir(root), `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "unknown"}.json`);
}

const empty = (): SessionState => ({ epoch: 0, surfaced: {}, turn: { signal: null, captured: false } });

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
  mkdirSync(sessionsDir(root), { recursive: true });
  return withLock(`${file}.lock`, () => {
    const s = readSession(root, sessionId);
    const value = fn(s);
    atomicWrite(file, JSON.stringify(scrubDeep(s, contextFor(root))));
    return value;
  });
}

export const agentKey = (agentId: unknown) => (typeof agentId === "string" && agentId ? agentId : "main");

/** Ids already shown in this agent's current context. */
export function surfacedIn(s: SessionState, agent: string): Set<string> {
  const seen = s.surfaced[agent] ?? {};
  return new Set(Object.keys(seen).filter((id) => seen[id] === s.epoch));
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
