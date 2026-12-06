// A lock file shared by every process that writes the store (hooks run in parallel, plus the MCP server).
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";

const STALE_MS = 10_000;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function tryAcquire(path: string): boolean {
  try {
    const fd = openSync(path, "wx");
    writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
    closeSync(fd);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return false;
  }
}

function breakIfStale(path: string): void {
  try {
    const age = Date.now() - statSync(path).mtimeMs;
    if (age > STALE_MS) unlinkSync(path);
  } catch {
    /* gone already */
  }
}

/** Run fn while holding the lock. Waits up to timeoutMs; breaks a lock older than 10 s. */
export function withLock<T>(path: string, fn: () => T, timeoutMs = 2_000): T {
  const deadline = Date.now() + timeoutMs;
  let wait = 5;
  while (!tryAcquire(path)) {
    breakIfStale(path);
    if (Date.now() > deadline) throw new Error("store is busy (lock held)");
    sleep(wait + Math.random() * wait);
    wait = Math.min(wait * 2, 100);
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(path, "utf8").startsWith(`${process.pid} `)) unlinkSync(path);
    } catch {
      /* already removed */
    }
  }
}
