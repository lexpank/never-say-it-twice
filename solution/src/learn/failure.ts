// What a failed command looks like to us: its key error line, a signature that is the same across
// sessions, and the project's failure log (counts per signature).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { shareFailures } from "../config.ts";
import { waitBudget, withLock } from "../store/lock.ts";
import { ensureMemoryDir } from "../store/store.ts";
import { persist } from "../store/persist.ts";
import { memoryPaths } from "../store/paths.ts";
import { containsKnown, contextFor, scrub } from "../secrets/scrub.ts";
import { commandFamily, squash } from "./command.ts";

const BEST = /\S*Error\b|error[:\[]|npm ERR!|fatal:/;
const KEY = /error|fail|not found|cannot|can't|unknown|missing|denied|refused|invalid|no such|unrecognized|requires?|must|not set|undefined/i;
// Lines that are not the error: npm's echo of the script, the exit code, progress and test-runner summaries.
const NOISE = /^(?:>|Exit code \d+|Error: Exit code \d+|[✓✔×❯]|PASS\b|FAIL\b|=+)/;

/** The line that says what went wrong: the first that names an error, else the first that looks like one, else the last line. */
export function keyLine(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !NOISE.test(l));
  return (lines.find((l) => BEST.test(l)) ?? lines.find((l) => KEY.test(l)) ?? lines.at(-1) ?? "").slice(0, 300);
}

/** A command or error as we keep it: this project's folder as `.` and the home folder as `~` (done first: the scrubber takes long absolute paths for secrets), and no secrets. */
export function cleanText(root: string, text: string): string {
  let t = text;
  for (const [dir, to] of [[root, "."], [process.env.HOME, "~"]] as const) if (dir && dir.length > 1) t = t.split(dir).join(to);
  return scrub(t, contextFor(root)).text;
}
/** What stats keep of an action: a command's family, or "Tool path" (the path withheld when it holds a .env value). Scrubbed, then clipped. */
export function actionLabel(root: string, a: { command?: string; tool: string; path?: string }): string {
  if (a.command) return commandFamily(cleanCommand(root, a.command));
  const raw = `${a.tool} ${a.path ?? ""}`.trim();
  return containsKnown(raw, contextFor(root)) ? `${a.tool} (path withheld)` : cleanText(root, raw).slice(0, 200);
}
export const cleanCommand = (root: string, command: string) => squash(cleanText(root, command)).slice(0, 300);

// Quoted strings, paths, hex and numbers vary between runs; the rest of the line does not.
const normalise = (s: string) =>
  s
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "Q")
    .replace(/\S*\/\S*/g, "P")
    .replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{7,}\b/gi, "H")
    .replace(/\d+/g, "N")
    .toLowerCase();

export const signature = (program: string, error: string) =>
  "f_" + createHash("sha1").update(`${program}\n${normalise(error)}`).digest("hex").slice(0, 12);

export type FailureEntry = { count: number; firstAt: string; lastAt: string; command: string; error: string; lessonId?: string };
export type FailureLog = Record<string, FailureEntry>;

const MAX_SIGS = 200;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/** The two possible homes of the log: per machine (ignored), or committed for the team. */
export function logFiles(root: string) {
  const p = memoryPaths(root);
  return { local: join(p.state, "failures.json"), shared: join(p.dir, "failures.json") };
}

function readFile(file: string): FailureLog {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as FailureLog) : {};
  } catch {
    return {};
  }
}

/** Both files are read, so flipping the setting loses nothing. */
export function readLog(root: string): FailureLog {
  const { local, shared } = logFiles(root);
  const out = readFile(local);
  for (const [sig, e] of Object.entries(readFile(shared))) {
    const o = out[sig];
    out[sig] = !o
      ? e
      : {
          ...(o.lastAt >= e.lastAt ? o : e),
          count: Math.max(o.count, e.count),
          firstAt: o.firstAt < e.firstAt ? o.firstAt : e.firstAt,
          ...((o.lessonId ?? e.lessonId) ? { lessonId: (o.lessonId ?? e.lessonId)! } : {}),
        };
  }
  return out;
}

/** Lesson-less entries expire after 30 days; at most 200 signatures stay, newest first. */
export function tidy(log: FailureLog, now = Date.now()): void {
  for (const [sig, e] of Object.entries(log)) if (!e.lessonId && now - Date.parse(e.lastAt) > MAX_AGE_MS) delete log[sig];
  const sigs = Object.keys(log).sort((a, b) => (log[b]!.lastAt < log[a]!.lastAt ? -1 : 1));
  for (const sig of sigs.slice(MAX_SIGS)) delete log[sig];
}

/**
 * Change the log under a lock and write it (scrubbed). Entries seen once stay per machine; with sharing on,
 * those seen twice or linked to a lesson go to the committed file, and only when it really changed.
 */
export function updateLog<T>(root: string, fn: (log: FailureLog) => T): T {
  const paths = memoryPaths(root);
  ensureMemoryDir(paths);
  mkdirSync(paths.state, { recursive: true });
  const files = logFiles(root);
  // Hooks have a 1.5 s budget, so never wait long for the lock.
  return withLock(
    join(paths.state, "failures.lock"),
    () => {
      const log = readLog(root);
      const value = fn(log);
      tidy(log);
      const share = shareFailures(root);
      const mine: FailureLog = {};
      const team: FailureLog = {};
      for (const [sig, e] of Object.entries(log)) (share && (e.count >= 2 || e.lessonId) ? team : mine)[sig] = e;
      const write = (file: string, part: FailureLog) => {
        persist(root, "failures", file, part);
      };
      write(files.local, mine);
      if (share && (Object.keys(team).length || existsSync(files.shared))) write(files.shared, team);
      return value;
    },
    waitBudget(800),
  );
}

/** Count one more occurrence; returns the new count. Command and error must already be scrubbed. */
export function recordFailure(root: string, sig: string, command: string, error: string): number {
  return updateLog(root, (log) => {
    const now = new Date().toISOString();
    const e = log[sig];
    log[sig] = { ...e, count: (e?.count ?? 0) + 1, firstAt: e?.firstAt ?? now, lastAt: now, command, error };
    return log[sig]!.count;
  });
}
