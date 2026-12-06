// The rule store. load() reads without locking; mutate() is the only way to write.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { MEMORY_GITIGNORE, memoryPaths, type MemoryPaths } from "./paths.ts";
import { normalize, ruleProblem, sortRules, STORE_VERSION, type Rule } from "./schema.ts";
import { withLock } from "./lock.ts";
import { render } from "./rulesmd.ts";
import { overlayStale, writeLife as writeLifeFile, type Life } from "./lifestate.ts";
import { contextFor, mostlySecret, scrubDeep, type Redaction } from "../secrets/scrub.ts";
import { audit } from "../util/log.ts";

export type Loaded = {
  rules: Rule[];
  /** Records that failed validation. Kept on write, never used. */
  invalid: { record: unknown; problem: string }[];
  /** Set when the file can't be safely rewritten: unparseable (e.g. a merge conflict), unknown shape, or newer format. */
  readOnly: false | string;
};

export function readStore(paths: MemoryPaths): Loaded {
  if (!existsSync(paths.rules)) return { rules: [], invalid: [], readOnly: false };
  let raw: unknown;
  let mtime: string;
  try {
    raw = JSON.parse(readFileSync(paths.rules, "utf8"));
    mtime = statSync(paths.rules).mtime.toISOString();
  } catch {
    return { rules: [], invalid: [], readOnly: "rules.json is not valid JSON (a merge conflict?)" };
  }
  // Only the exact shape we write is rewritable. Anything else may be a person's hand edit: never clobber it.
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { rules: [], invalid: [], readOnly: "rules.json is not an object with a rules list" };
  const file = raw as Record<string, unknown>;
  if (typeof file.version !== "number" || !Array.isArray(file.rules))
    return { rules: [], invalid: [], readOnly: "rules.json needs a numeric version and a rules list" };
  if (file.version > STORE_VERSION) return { rules: [], invalid: [], readOnly: `rules.json is format ${file.version}, newer than this plugin` };
  const rules: Rule[] = [];
  const invalid: Loaded["invalid"] = [];
  for (const rec of file.rules) {
    const r = normalize(rec, mtime);
    const problem = ruleProblem(r);
    if (problem) invalid.push({ record: rec, problem });
    else rules.push(r as Rule);
  }
  return { rules, invalid, readOnly: false };
}

/** Rules for reading (recall, briefing, lists): with this checkout's stale flags laid over them. mutate() never sees those. */
export function load(root: string): Loaded {
  const l = readStore(memoryPaths(root));
  overlayStale(root, l.rules);
  return l;
}

export const writeLife = (root: string, life: Life) => writeLifeFile(root, life, atomicWrite);

export function ensureMemoryDir(paths: MemoryPaths): void {
  mkdirSync(paths.dir, { recursive: true });
  if (!existsSync(paths.gitignore)) writeFileSync(paths.gitignore, MEMORY_GITIGNORE);
}

export function atomicWrite(path: string, body: string): void {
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
 * Lock, re-read, apply fn, scrub every string, validate, write atomically, record what changed in the log.
 * fn gets a copy of all rules (any status) and returns the new list plus any value.
 */
export function mutate<T>(root: string, fn: (rules: Rule[]) => { rules: Rule[]; value: T }): MutateResult<T> {
  const paths = memoryPaths(root);
  ensureMemoryDir(paths);
  const ctx = contextFor(root);
  return withLock(paths.lock, () => {
    const current = readStore(paths);
    if (current.readOnly) throw new Error(`${current.readOnly}; left untouched`);
    const { rules: next, value } = fn(structuredClone(current.rules));
    const redactions: Redaction[] = [];
    const rejected: string[] = [];
    const clean: Rule[] = [];
    for (const r of next) {
      const scrubbed = scrubDeep(r, ctx, redactions);
      if (scrubbed.text !== r.text && mostlySecret(scrubbed.text)) {
        rejected.push(r.id);
        continue;
      }
      const problem = ruleProblem(scrubbed);
      if (problem) throw new Error(`refusing to write an invalid rule (${problem})`);
      clean.push(scrubbed);
    }
    const file = {
      version: STORE_VERSION,
      rules: [...sortRules(clean).map(ordered), ...current.invalid.map((i) => scrubDeep(i.record, ctx))],
    };
    atomicWrite(paths.rules, JSON.stringify(file, null, 2) + "\n");
    try {
      const md = render(clean);
      if (!existsSync(paths.rulesmd) || readFileSync(paths.rulesmd, "utf8") !== md) atomicWrite(paths.rulesmd, md);
    } catch {
      /* the readable copy is best effort: rules.json is the record */
    }

    const before = new Map(current.rules.map((r) => [r.id, JSON.stringify(r)]));
    const after = new Set(clean.map((r) => r.id));
    audit(root, {
      event: "store-write",
      added: clean.filter((r) => !before.has(r.id)).map((r) => r.id),
      changed: clean.filter((r) => before.has(r.id) && before.get(r.id) !== JSON.stringify(r)).map((r) => r.id),
      removed: current.rules.filter((r) => !after.has(r.id)).map((r) => r.id),
      ...(rejected.length ? { rejectedAsSecret: rejected } : {}),
      ...(redactions.length ? { redactions: redactions.map((x) => x.kind) } : {}),
      ...(current.invalid.length ? { invalidKept: current.invalid.map((i) => i.problem) } : {}),
    });
    return { value, rules: clean, rejected, redactions };
  });
}

// Fields in reading order, so rules.json reads well in a diff; unknown fields keep their place at the end.
const ORDER = ["id", "text", "why", "who", "when", "kind", "scope", "expires", "anchors", "enforce", "status", "ended", "supersedes", "supersededBy", "probation", "backedBy", "session"];
function ordered(r: Rule): Rule {
  const out: Record<string, unknown> = {};
  for (const k of ORDER) if ((r as Record<string, unknown>)[k] !== undefined) out[k] = (r as Record<string, unknown>)[k];
  for (const [k, v] of Object.entries(r)) if (!(k in out)) out[k] = v;
  return out as Rule;
}

const B32 = "abcdefghijkmnpqrstuvwxyz23456789";
export function newId(): string {
  let s = "r_";
  for (const b of randomBytes(8)) s += B32[b & 31];
  return s;
}
