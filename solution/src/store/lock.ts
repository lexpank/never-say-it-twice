// A lock file shared by every process that writes the store (hooks run in parallel, plus the MCP server).
import { closeSync, linkSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";

const STALE_MS = 10_000;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function tryAcquire(path: string, token: string): boolean {
  try {
    const fd = openSync(path, "wx");
    writeSync(fd, token);
    closeSync(fd);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return false;
  }
}

/**
 * Remove a lock whose holder crashed. Two waiters may both see it as stale, so the lock is first moved
 * aside atomically; if what we moved turns out to be fresh (another waiter already replaced it), it is
 * put back, so a live holder never loses its lock.
 */
function breakIfStale(path: string): void {
  try {
    if (Date.now() - statSync(path).mtimeMs <= STALE_MS) return;
    const aside = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.stale`;
    renameSync(path, aside);
    if (Date.now() - statSync(aside).mtimeMs <= STALE_MS) {
      try {
        linkSync(aside, path); // put the fresh lock back; fails if someone took the path meanwhile
      } catch {
        /* the path is taken again: the fresh lock's holder keeps running under the new one */
      }
    }
    unlinkSync(aside);
  } catch {
    /* gone already, or someone else is handling it */
  }
}

let deadline = Infinity;
/** A hook sets the time by which it must be done; every lock wait then draws on what is left. */
export const setDeadline = (at: number) => void (deadline = at);
/** How long a lock may be waited for: `normal` outside a hook; inside, what is left of the hook's budget, at most `cap` ms (0 = one try). */
export const waitBudget = (normal: number, cap = 300) => (deadline === Infinity ? normal : Math.max(0, Math.min(cap, deadline - Date.now())));

/** Run fn while holding the lock. Waits up to timeoutMs; breaks a lock older than 10 s. */
export function withLock<T>(path: string, fn: () => T, timeoutMs = 2_000): T {
  const token = `${process.pid} ${randomBytes(4).toString("hex")} ${new Date().toISOString()}\n`;
  const deadline = Date.now() + timeoutMs;
  let wait = 5;
  while (!tryAcquire(path, token)) {
    breakIfStale(path);
    if (Date.now() > deadline) throw new Error("store is busy (lock held)");
    sleep(wait + Math.random() * wait);
    wait = Math.min(wait * 2, 100);
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(path, "utf8") === token) unlinkSync(path);
    } catch {
      /* already removed */
    }
  }
}
