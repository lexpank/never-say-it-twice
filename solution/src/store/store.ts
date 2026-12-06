// The rule store. load() reads without locking; mutate() is the only way to write.
import { existsSync, fsyncSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { MEMORY_GITIGNORE, memoryPaths, type MemoryPaths } from "./paths.ts";
import { normalize, ruleProblem, sortRules, STORE_VERSION, type Rule, type StoreFile } from "./schema.ts";
import { withLock } from "./lock.ts";
import { contextFor, mostlySecret, scrub, scrubDeep, type Redaction } from "../secrets/scrub.ts";

export type Loaded = {
  rules: Rule[];
  /** Records that failed validation. Kept on write, never used. */
  invalid: { record: unknown; problem: string }[];
  /** True when the file is a newer format than we understand: never overwrite it. */
  readOnly: boolean;
};

export function readStore(paths: MemoryPaths): Loaded {
  if (!existsSync(paths.rules)) return { rules: [], invalid: [], readOnly: false };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(paths.rules, "utf8"));
  } catch {
    // Unparseable: treat as read-only so we never clobber what a person may be fixing by hand.
    return { rules: [], invalid: [], readOnly: true };
  }
  const file = raw as Partial<StoreFile>;
  if (typeof file.version === "number" && file.version > STORE_VERSION) return { rules: [], invalid: [], readOnly: true };
  const rules: Rule[] = [];
  const invalid: Loaded["invalid"] = [];
  for (const rec of Array.isArray(file.rules) ? file.rules : []) {
    const r = normalize(rec);
    const problem = ruleProblem(r);
    if (problem) invalid.push({ record: rec, problem });
    else rules.push(r as Rule);
  }
  return { rules, invalid, readOnly: false };
}

export function load(root: string): Loaded {
  return readStore(memoryPaths(root));
}

export function ensureMemoryDir(paths: MemoryPaths): void {
  mkdirSync(paths.dir, { recursive: true });
  if (!existsSync(paths.gitignore)) writeFileSync(paths.gitignore, MEMORY_GITIGNORE);
}

function atomicWrite(path: string, body: string): void {
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, body);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

export type MutateResult<T> = {
  value: T;
  rules: Rule[];
  /** Rules dropped because they were mostly secret. */
  rejected: string[];
  redactions: Redaction[];
};

/**
 * Lock, re-read, apply fn, scrub every string, validate, write atomically.
 * fn gets a copy of the active-or-not rules list and returns the new list plus any value.
 */
export function mutate<T>(root: string, fn: (rules: Rule[]) => { rules: Rule[]; value: T }): MutateResult<T> {
  const paths = memoryPaths(root);
  ensureMemoryDir(paths);
  const ctx = contextFor(root);
  return withLock(paths.lock, () => {
    const current = readStore(paths);
    if (current.readOnly) throw new Error("rules.json is in a format this version cannot write; left untouched");
    const { rules: next, value } = fn(structuredClone(current.rules));
    const redactions: Redaction[] = [];
    const rejected: string[] = [];
    const clean: Rule[] = [];
    for (const r of next) {
      const before = r.text;
      const scrubbed = scrubDeep(r, ctx, redactions);
      if (scrubbed.text !== before && mostlySecret(before, scrubbed.text)) {
        rejected.push(r.id);
        continue;
      }
      const problem = ruleProblem(scrubbed);
      if (problem) throw new Error(`refusing to write an invalid rule (${problem})`);
      clean.push(scrubbed);
    }
    const file = {
      version: STORE_VERSION,
      rules: [...sortRules(clean), ...current.invalid.map((i) => scrubDeep(i.record, ctx))],
    };
    atomicWrite(paths.rules, JSON.stringify(file, null, 2) + "\n");
    return { value, rules: clean, rejected, redactions };
  });
}

const B32 = "abcdefghijkmnpqrstuvwxyz23456789";
export function newId(): string {
  const bytes = randomBytes(8);
  let s = "r_";
  for (const b of bytes) s += B32[b % B32.length];
  return s;
}

/** Scrub a single string for anything that is persisted outside rules.json (state files, CLAUDE.md). */
export function clean(root: string, text: string): string {
  return scrub(text, contextFor(root)).text;
}
