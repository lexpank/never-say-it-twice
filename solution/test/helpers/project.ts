import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rule } from "../../src/store/schema.ts";

/** A throwaway project folder with a .git dir, so projectRoot() stops there. */
export function tempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "nsit-proj-"));
  mkdirSync(join(dir, ".git"));
  return dir;
}

export function rule(over: Partial<Rule> = {}): Rule {
  return {
    id: over.id ?? `r_${Math.random().toString(36).slice(2, 10)}`,
    text: "Run the unit tests with npm run test:unit",
    who: "user",
    when: new Date().toISOString(),
    kind: "decision",
    scope: {},
    status: "active",
    stats: { surfaced: 0 },
    ...over,
  };
}

/** Every byte of every file under dir, concatenated: for "no secret anywhere on disk" checks. */
export function allBytes(dir: string): string {
  let out = "";
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out += allBytes(p);
    else out += readFileSync(p, "utf8");
  }
  return out;
}
