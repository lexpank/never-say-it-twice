// The only module that writes the plugin's files. One policy per data type, applied here, so a caller cannot bypass it.
// A test greps src/ and fails if any other module imports atomicWrite or appendFileSync.
import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ruleProblem, type Rule } from "./schema.ts";
import { render } from "./rulesmd.ts";
import { containsKnown, contextFor, mostlySecret, scrub, scrubDeep, type Redaction, type ScrubContext } from "../secrets/scrub.ts";

export type PersistType = "rules" | "rulesmd" | "session" | "failures" | "stats" | "audit" | "curate" | "life";
export type Persisted = { /** rules: the cleaned list as written */ rules: Rule[]; /** rules: ids refused */ rejected: string[]; /** false: a new or changed rule was refused and nothing was written */ written: boolean; /** rules: refused id -> the .env variable whose value the text held */ known: Record<string, string>; redactions: Redaction[] };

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
  r.text, r.why ?? "", ...Object.values(r.scope).flat(), ...(r.anchors ?? []), r.backedBy ?? "", r.ended?.why ?? "", r.source?.file ?? "",
  ...(r.expires && "branch" in r.expires ? [r.expires.branch] : []), ...(r.expires && "path" in r.expires ? [r.expires.path] : []),
  ...Object.values(r.enforce?.match ?? {}).flat(),
].filter((x): x is string => typeof x === "string");

const regexesCompile = (r: Rule) => [...(r.scope.commands ?? []), ...(r.enforce?.match?.commands ?? [])].every((c) => { try { return !!new RegExp(c); } catch { return false; } });

/**
 * scrubDeep for a rule, except command regexes: a mark inside one would change what it matches ("main" becoming a character class).
 * A new or changed rule with a regex the scrubber would touch is refused (undefined). In a stored rule the affected regex is dropped
 * (the scope command is gone; a derived enforce.match is dropped whole so it is re-derived), so no value stays and no regex is mangled.
 */
function scrubRule(r: Rule, ctx: ScrubContext, out: Redaction[], before: Rule | undefined): Rule | undefined {
  const bad = (c: string) => scrub(c, ctx).text !== c;
  const sc = r.scope.commands, mc = r.enforce?.match?.commands;
  const had = new Set([...(before?.scope.commands ?? []), ...(before?.enforce?.match?.commands ?? [])]);
  if ([...(sc ?? []), ...(mc ?? [])].some((c) => !had.has(c) && bad(c))) return undefined; // a regex that was not there before
  const x = structuredClone(r);
  delete x.source; // a hash is not text to scrub; ruleProblem checks its shape
  delete x.scope.commands;
  if (x.enforce?.match) delete x.enforce.match.commands;
  const s = scrubDeep(x, ctx, out);
  if (r.source) s.source = r.source;
  const keep = sc?.filter((c) => !bad(c));
  if (keep?.length) s.scope.commands = keep;
  if (mc) {
    if (mc.some(bad)) delete s.enforce!.match;
    else s.enforce!.match!.commands = mc;
  }
  return s;
}

const AUDIT_KEEP = new Set(["event", "at", "rule", "id", "to", "tool", "hook", "added", "changed", "removed", "redactions", "rejectedAsSecret", "refused", "invalidKept", "violations", "olderThanDays"]);
const clip = (t: unknown, n: number) => (typeof t === "string" ? t.slice(0, n) : t);
/** Clip every string to n chars, after scrubbing, except under the kept keys. */
function clipText<T>(v: T, n: number, keep: Set<string>, key?: string): T {
  if (typeof v === "string") return (key && keep.has(key) ? v : v.slice(0, n)) as T;
  if (Array.isArray(v)) return v.map((x) => clipText(x, n, keep, key)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clipText(x, n, keep, k)])) as T;
  return v;
}
const HEX = /^[0-9a-f]{7,64}$/;

/** What each state file may hold. Known .env values are checked on the raw text (a sample that holds one is dropped); redaction comes before clipping. */
function typePolicy(type: PersistType, value: unknown, ctx: ScrubContext, out: Redaction[]): unknown {
  const v = structuredClone(value) as Record<string, any>;
  const known = (t: unknown) => typeof t === "string" && !!containsKnown(t, ctx);
  const clean = <T>(x: T) => scrubDeep(x, ctx, out);
  switch (type) {
    case "session": {
      // No prompt text is kept. Bash samples are dropped when they hold a .env value, else scrubbed and clipped.
      delete v.turn?.snippet;
      v.bash = (v.bash ?? []).filter((c: string) => !known(c)).map((c: string) => clean(c).slice(0, 300));
      for (const a of Object.keys(v.failures ?? {})) v.failures[a] = v.failures[a].filter((f: any) => !known(f.command));
      // approvals: fingerprints are hex, labels scrubbed then clipped (withheld when they hold a .env value), reasons scrubbed then clipped
      for (const m of [v.denials, v.holds, v.grants]) for (const [k, e] of Object.entries<any>(m ?? {})) if (!HEX.test(e?.fp)) delete m[k];
      for (const m of [v.denials, v.holds]) for (const e of Object.values<any>(m ?? {})) if (known(e.label)) e.label = "(withheld)";
      const s = clean(v);
      for (const f of Object.values<any[]>(s.failures ?? {}).flat()) if (f.command) f.command = clip(f.command, 300);
      for (const m of [s.denials, s.holds]) for (const e of Object.values<any>(m ?? {})) e.label = clip(e.label, 360);
      for (const m of [s.holds, s.grants]) for (const e of Object.values<any>(m ?? {})) e.reason = clip(e.reason, 120);
      return s;
    }
    case "failures": {
      for (const [sig, e] of Object.entries<any>(v)) if (known(e.command) || known(e.error)) delete v[sig];
      const s = clean(v);
      for (const e of Object.values<any>(s)) (e.command = clip(e.command, 300)), (e.error = clip(e.error, 300));
      return s;
    }
    case "stats": {
      // an action is a command family or "Tool path"; one holding a .env value is withheld
      for (const e of Object.values<any>(v)) for (const a of [...(e.violations ?? []), ...(e.evidence ?? [])]) if (known(a.action)) a.action = String(a.action).split(" ")[0] + " (withheld)";
      const s = clean(v);
      for (const e of Object.values<any>(s)) for (const a of [...(e.violations ?? []), ...(e.evidence ?? [])]) a.action = clip(a.action, 200);
      return s;
    }
    case "curate": {
      v.lines = (v.lines ?? []).filter((l: any) => ![l.text, l.raw, l.part].some(known));
      if (v.hintKey !== undefined && !/^(?:[0-9a-f]{12})?$/.test(v.hintKey)) delete v.hintKey;
      return clean(v);
    }
    case "life": {
      const s = clean(v);
      for (const x of Object.values<any>(s.stale ?? {})) x.why = clip(x.why, 200);
      const hexes = (o: Record<string, string>) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, x]) => HEX.test(x) && scrub(k, ctx).text === k && !known(k)));
      s.tips = hexes(v.tips);
      s.bases = hexes(v.bases);
      s.squash = Object.fromEntries(Object.entries<boolean>(v.squash ?? {}).filter(([k, x]) => /^[0-9a-f]{7,64}\|[0-9a-f]{7,64}$/.test(k) && typeof x === "boolean"));
      return s;
    }
    default:
      return clean(v);
  }
}

const same = (file: string, text: string) => existsSync(file) && readFileSync(file, "utf8") === text;

/**
 * value by type: rules {rules, invalid: unknown[], order: (r: Rule) => Rule}, rulesmd Rule[], audit a log entry,
 * every other type the JSON-able state. Returns what was cleaned (rules only).
 */
export function persist(root: string, type: PersistType, file: string, value: unknown): Persisted {
  const ctx = contextFor(root);
  const redactions: Redaction[] = [];
  const done: Persisted = { rules: [], rejected: [], written: true, known: {}, redactions };
  switch (type) {
    case "rules": {
      const v = value as { rules: Rule[]; before: Rule[]; invalid: unknown[]; version: number; order: (r: Rule) => Rule; sort: (r: Rule[]) => Rule[] };
      const was = new Map(v.before.map((r) => [r.id, JSON.stringify(r)]));
      // All or nothing: a new or changed rule that is refused (a .env value, mostly secret, a matcher that does not compile) stops the whole write.
      let refused = false;
      for (const r of v.rules) {
        const fresh = was.get(r.id) !== JSON.stringify(r);
        // only text that is new or edited is checked: a status-only change keeps its old (redacted) text
        const old = new Set(freeText(v.before.find((b) => b.id === r.id) ?? ({ text: "", scope: {} } as Rule)));
        const name = fresh ? containsKnown(freeText(r).filter((t) => !old.has(t)).join("\n"), ctx) : undefined;
        if (name) done.known[r.id] = name;
        const scrubbed = name ? r : scrubRule(r, ctx, redactions, v.before.find((b) => b.id === r.id));
        if (!scrubbed) {
          done.rejected.push(r.id);
          refused = true;
          continue;
        }
        const secret = !name && scrubbed.text !== r.text && mostlySecret(scrubbed.text);
        if (name || secret || (fresh && !regexesCompile(scrubbed))) {
          done.rejected.push(r.id);
          refused ||= fresh;
          continue;
        }
        const problem = ruleProblem(scrubbed);
        if (problem) throw new Error(`refusing to write an invalid rule (${problem})`);
        done.rules.push(scrubbed);
      }
      if (refused) return { ...done, written: false };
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
      // ids, counts, kinds and our own problem strings pass; any other text is scrubbed and clipped to 120
      appendFileSync(file, JSON.stringify(clipText(scrubDeep(value, ctx, redactions), 120, AUDIT_KEEP)) + "\n");
      break;
    default: {
      const text = JSON.stringify(typePolicy(type, value, ctx, redactions), null, type === "failures" ? 2 : type === "stats" ? 1 : undefined) + (type === "failures" || type === "life" ? "\n" : "");
      if (type !== "failures" || !same(file, text)) atomicWrite(file, text);
    }
  }
  return done;
}
