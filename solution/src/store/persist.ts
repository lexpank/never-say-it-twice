// The only module that writes the plugin's files. One policy per data type, applied here, so a caller cannot bypass it.
// A test greps src/ and fails if any other module imports atomicWrite or appendFileSync.
import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ruleProblem, type Rule } from "./schema.ts";
import { render } from "./rulesmd.ts";
import { containsKnown, contextFor, mostlySecret, scrub, scrubDeep, type Redaction } from "../secrets/scrub.ts";

export type PersistType = "rules" | "rulesmd" | "session" | "failures" | "stats" | "audit" | "curate" | "life";
export type Persisted = { /** rules: the cleaned list as written */ rules: Rule[]; /** rules: ids refused */ rejected: string[]; /** rules: refused id -> the .env variable whose value the text held */ known: Record<string, string>; redactions: Redaction[] };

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

/** The prose fields of a rule: where a pasted credential would sit. */
const freeText = (r: Rule): string[] => [
  r.text, r.why ?? "", ...Object.values(r.scope).flat(), ...(r.anchors ?? []), r.backedBy ?? "", r.ended?.why ?? "",
  ...(r.expires && "branch" in r.expires ? [r.expires.branch] : []), ...(r.expires && "path" in r.expires ? [r.expires.path] : []),
  ...Object.values(r.enforce?.match ?? {}).flat(),
].filter((x): x is string => typeof x === "string");

const same = (file: string, text: string) => existsSync(file) && readFileSync(file, "utf8") === text;

/**
 * value by type: rules {rules, invalid: unknown[], order: (r: Rule) => Rule}, rulesmd Rule[], audit a log entry,
 * every other type the JSON-able state. Returns what was cleaned (rules only).
 */
export function persist(root: string, type: PersistType, file: string, value: unknown): Persisted {
  const ctx = contextFor(root);
  const redactions: Redaction[] = [];
  const done: Persisted = { rules: [], rejected: [], known: {}, redactions };
  switch (type) {
    case "rules": {
      const v = value as { rules: Rule[]; before: Rule[]; invalid: unknown[]; version: number; order: (r: Rule) => Rule; sort: (r: Rule[]) => Rule[] };
      const was = new Map(v.before.map((r) => [r.id, JSON.stringify(r)]));
      for (const r of v.rules) {
        // A new or changed rule that holds a value from .env is refused (a changed one keeps its old text); an old one is only redacted.
        const name = was.get(r.id) === JSON.stringify(r) ? undefined : containsKnown(freeText(r).join("\n"), ctx);
        if (name) {
          done.rejected.push(r.id);
          done.known[r.id] = name;
          const old = v.before.find((b) => b.id === r.id);
          if (old) done.rules.push(scrubDeep(old, ctx));
          continue;
        }
        const scrubbed = scrubDeep(r, ctx, redactions);
        if (scrubbed.text !== r.text && mostlySecret(scrubbed.text)) {
          done.rejected.push(r.id);
          continue;
        }
        const problem = ruleProblem(scrubbed);
        if (problem) throw new Error(`refusing to write an invalid rule (${problem})`);
        done.rules.push(scrubbed);
      }
      const out = { version: v.version, rules: [...v.sort(done.rules).map(v.order), ...v.invalid.map((i) => scrubDeep(i, ctx, redactions, true))] };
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
