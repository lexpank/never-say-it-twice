// The only module that writes the plugin's files. One policy per data type, applied here, so a caller cannot bypass it.
// A test greps src/ and fails if any other module imports atomicWrite or appendFileSync.
import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ruleProblem, type Rule } from "./schema.ts";
import { render } from "./rulesmd.ts";
import { contextFor, mostlySecret, scrub, scrubDeep, type Redaction } from "../secrets/scrub.ts";

export type PersistType = "rules" | "rulesmd" | "session" | "failures" | "stats" | "audit" | "curate" | "life";
export type Persisted = { /** rules: the cleaned list as written */ rules: Rule[]; /** rules: ids refused */ rejected: string[]; redactions: Redaction[] };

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

const same = (file: string, text: string) => existsSync(file) && readFileSync(file, "utf8") === text;

/**
 * value by type: rules {rules, invalid: unknown[], order: (r: Rule) => Rule}, rulesmd Rule[], audit a log entry,
 * every other type the JSON-able state. Returns what was cleaned (rules only).
 */
export function persist(root: string, type: PersistType, file: string, value: unknown): Persisted {
  const ctx = contextFor(root);
  const redactions: Redaction[] = [];
  const done: Persisted = { rules: [], rejected: [], redactions };
  switch (type) {
    case "rules": {
      const v = value as { rules: Rule[]; invalid: unknown[]; version: number; order: (r: Rule) => Rule; sort: (r: Rule[]) => Rule[] };
      for (const r of v.rules) {
        const scrubbed = scrubDeep(r, ctx, redactions);
        if (scrubbed.text !== r.text && mostlySecret(scrubbed.text)) {
          done.rejected.push(r.id);
          continue;
        }
        const problem = ruleProblem(scrubbed);
        if (problem) throw new Error(`refusing to write an invalid rule (${problem})`);
        done.rules.push(scrubbed);
      }
      const out = { version: v.version, rules: [...v.sort(done.rules).map(v.order), ...v.invalid.map((i) => scrubDeep(i, ctx))] };
      atomicWrite(file, JSON.stringify(out, null, 2) + "\n");
      break;
    }
    case "rulesmd": {
      const md = scrub(render(value as Rule[]), ctx).text;
      if (!same(file, md)) atomicWrite(file, md);
      break;
    }
    case "audit":
      appendFileSync(file, JSON.stringify(scrubDeep(value, ctx)) + "\n");
      break;
    default: {
      const pretty = type === "failures" ? 2 : type === "stats" ? 1 : undefined;
      const text = JSON.stringify(scrubDeep(value, ctx), null, pretty) + (type === "failures" || type === "life" ? "\n" : "");
      if (type !== "failures" || !same(file, text)) atomicWrite(file, text);
    }
  }
  return done;
}
