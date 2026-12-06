// The curator: what is untidy in the CLAUDE.md files and in memory, as exact proposed edits. The plugin never edits
// CLAUDE.md itself; Claude's Edit does, and the user accepts each one.
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { compare, prep, type Kind, type Prep } from "./compare.ts";
import { isInstructionFile, parseLines, readCache, scan, updateCache, type Line } from "./claudemd.ts";
import { load, mutate } from "../store/store.ts";
import type { Rule } from "../store/schema.ts";
import { readStats } from "../state/stats.ts";
import { contextFor, scrub, type ScrubContext } from "../secrets/scrub.ts";
import { pathsIn } from "../recall/glob.ts";
import { anchorMissing, fixedPrefix } from "../lifecycle/anchors.ts";
import { hasGit, newG, renamedTo, renames } from "../lifecycle/git.ts";
import { memoryPaths, relInside } from "../store/paths.ts";
import { audit } from "../util/log.ts";
import { context, type HookOutput } from "../hooks/io.ts";

const DAY = 864e5;
export const RETIRE_AFTER_DAYS = 60;
export const PRUNE_AFTER_DAYS = 90;

/** A CLAUDE.md line or a remembered rule, as the other side of a hit. */
export type Ref = { ref: string; text: string; rule?: string };
export type Hit = { kind: "duplicate" | "conflict"; other: Ref };

const q = (t: string) => `"${t.length > 120 ? t.slice(0, 117) + "..." : t}"`;
const lineRef = (l: Line): Ref => ({ ref: `${l.file}:${l.line}`, text: l.text });
const ruleRef = (r: Rule, ctx: ScrubContext): Ref => ({ ref: `[${r.id}]`, text: scrub(r.text, ctx).text, rule: r.id });
const live = (r: Rule) => r.status === "active" || r.status === "stale";

/** Two rules with the same commands (or paths) and a shared word, but different advice, may contradict. */
function sameScope(a: Rule, b: Rule): boolean {
  const k = (l?: string[]) => (l?.length ? [...l].sort().join("\n") : "");
  return (!!k(a.scope.commands) && k(a.scope.commands) === k(b.scope.commands)) || (!!k(a.scope.paths) && k(a.scope.paths) === k(b.scope.paths));
}

function ruleKind(a: Rule, pa: Prep, b: Rule, pb: Prep): Kind | undefined {
  const k = compare(pa, pb);
  if (k === "duplicate" || k === "conflict") return k;
  return sameScope(a, b) && [...pa.core].some((w) => pb.core.has(w)) ? "conflict" : k;
}

/** What a new or changed text collides with: CLAUDE.md lines and live rules. Conflicts first. */
export function hitsFor(root: string, text: string, lines: Line[], rules: Rule[], skip?: (l: Line) => boolean): Hit[] {
  const p = prep(text);
  const out: Hit[] = [];
  const ctx = contextFor(root);
  for (const l of lines) {
    const k = skip?.(l) ? undefined : compare(p, prep(l.text));
    if (k === "duplicate" || k === "conflict") out.push({ kind: k, other: lineRef(l) });
  }
  for (const r of rules) {
    const k = compare(p, prep(r.text));
    if (k === "duplicate" || k === "conflict") out.push({ kind: k, other: ruleRef(r, ctx) });
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "conflict" ? -1 : 1));
}

/** The "Conflicts:" / "Duplicates:" part of a remember or update_rule reply; "" when nothing collides. */
export function conflictsSection(root: string, text: string, others: Rule[]): string {
  let hits: Hit[];
  try {
    hits = hitsFor(root, text, scan(root).lines, others.filter(live)).slice(0, 3);
  } catch {
    return ""; // a check must never cost the save
  }
  const lines: string[] = [];
  for (const [kind, head] of [["conflict", "Conflicts:"], ["duplicate", "Duplicates:"]] as const) {
    const mine = hits.filter((h) => h.kind === kind);
    if (!mine.length) continue;
    lines.push(head);
    for (const { other: o } of mine) {
      const say = kind === "conflict" ? "says the opposite" : "says the same";
      const act = o.rule
        ? kind === "conflict"
          ? `If the new rule replaces it, call update_rule with id ${o.rule} and status "retired".`
          : `Keep one: call forget for the one that is not needed (id ${o.rule}).`
        : kind === "conflict"
          ? "Replace that line (Edit), don't keep both."
          : "No need to say it twice: delete one of the two (Edit).";
      lines.push(`- ${o.ref} ${q(o.text)} ${say}. ${act}`);
    }
  }
  return lines.join("\n");
}

/** PostToolUse on Edit/Write of an instruction file: does a line the edit added repeat or contradict another line or a rule? */
export function afterEdit(root: string, input: Record<string, unknown>): HookOutput | undefined {
  const file = typeof input.file_path === "string" ? relInside(root, input.file_path) : undefined;
  if (!file || !isInstructionFile(file)) return;
  const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]).map((e) => e.new_string) : [];
  const added = [input.new_string, input.content, ...edits].filter((s): s is string => typeof s === "string").join("\n");
  const ctx = contextFor(root);
  const mine = new Set(parseLines(added).map((l) => scrub(l.text, ctx).text));
  if (!mine.size) return;
  const { lines } = scan(root); // reads the file as it is now
  const rules = load(root).rules.filter(live);
  const notes: string[] = [];
  for (const l of lines.filter((x) => x.file === file && mine.has(x.text))) {
    for (const h of hitsFor(root, l.text, lines, rules, (o) => o.file === l.file && o.line === l.line)) {
      notes.push(`${file}:${l.line} ${q(l.text)} now ${h.kind === "conflict" ? "contradicts" : "repeats"} ${h.other.ref} ${q(h.other.text)}`);
    }
  }
  if (!notes.length) return;
  const more = notes.length > 3 ? ` (+${notes.length - 3} more)` : "";
  return context("PostToolUse", `never-say-it-twice: ${notes.slice(0, 3).join("; ")}${more}. Keep one line: edit or delete the other (or update_rule/forget if it is a remembered rule), and ask the user if unsure which holds.`);
}

type Pair = { a: Ref; b: Ref; fileA?: Line; kind: "duplicate" | "conflict" | "related"; memory?: boolean };
type Analysis = { files: number; lines: number; pairs: Pair[]; stale: { l: Line; path: string; to?: string }[]; scoped: { l: Line; path: string }[]; temp: Line[]; retire: { r: Rule; days: number }[] };

const TEMP = /\b(for now|until|temporar(?:y|ily)|right now|currently|this (?:week|sprint|month|quarter)|deadline|by (?:mon|tues|wednes|thurs|fri)day)\b|\b\d{4}-\d{2}-\d{2}\b/i;

function analyze(root: string): Analysis {
  const { files, lines } = scan(root);
  const store = load(root);
  const rules = store.readOnly ? [] : store.rules.filter(live);
  const ctx = contextFor(root);
  const pl = lines.map((l) => prep(l.text));
  const pr = rules.map((r) => prep(r.text));
  const pairs: Pair[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const kind = compare(pl[i]!, pl[j]!);
      if (kind) pairs.push({ a: lineRef(lines[i]!), b: lineRef(lines[j]!), fileA: lines[i]!, kind });
    }
    for (let j = 0; j < rules.length; j++) {
      const kind = compare(pl[i]!, pr[j]!);
      if (kind) pairs.push({ a: lineRef(lines[i]!), b: ruleRef(rules[j]!, ctx), fileA: lines[i]!, kind, memory: true });
    }
  }
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const kind = ruleKind(rules[i]!, pr[i]!, rules[j]!, pr[j]!);
      if (kind) pairs.push({ a: ruleRef(rules[i]!, ctx), b: ruleRef(rules[j]!, ctx), kind, memory: true });
    }
  }

  // Paths in a line: a file path (has an extension) or a folder written with a trailing slash. Relative to the root or to the file's folder.
  const stale: Analysis["stale"] = [];
  const scoped: Analysis["scoped"] = [];
  const g = newG(root);
  let ren: [string, string][] | undefined;
  for (const l of lines) {
    for (const p of pathsIn(l.text)) {
      if (/[*?{[]/.test(p) || /^https?:/.test(p)) continue;
      const firm = /\.\w{1,5}$/.test(p) || p.endsWith("/");
      const rel = fixedPrefix(p);
      const near = join(dirname(l.file), rel).replace(/^\.\//, "");
      if (firm && anchorMissing(root, rel) && anchorMissing(root, near)) {
        ren ??= hasGit(g) ? renames(g) : [];
        stale.push({ l, path: p, to: renamedTo(ren, rel) });
      } else if (rel.includes("/") && (!l.file.includes("/") || l.file === ".claude/CLAUDE.md")) {
        try {
          if (anchorMissing(root, rel) === false && statSync(join(root, rel)).isDirectory()) scoped.push({ l, path: rel });
        } catch {
          /* gone between the two checks */
        }
      }
    }
  }
  const stats = readStats(root);
  const retire = rules
    .filter((r) => r.status === "active" && (r.scope.paths?.length || r.scope.commands?.length) && (stats[r.id]?.surfaced ?? 0) === 0)
    .map((r) => ({ r, days: Math.floor((Date.now() - Date.parse(r.when)) / DAY) }))
    .filter((x) => x.days >= RETIRE_AFTER_DAYS);
  return { files: files.length, lines: lines.length, pairs, stale, scoped, temp: lines.filter((l) => TEMP.test(l.text)), retire };
}

/** One line for SessionStart: CLAUDE.md issues, at most once a day, and only where the project has a memory folder to remember that in. */
export function hint(root: string): string {
  if (!existsSync(memoryPaths(root).dir)) return "";
  const c = readCache(root);
  if (c.hintAt && Date.now() - Date.parse(c.hintAt) < DAY) return "";
  const a = analyze(root);
  const mine = a.pairs.filter((p) => p.fileA && p.kind !== "related");
  const parts = [
    [mine.filter((p) => p.kind === "duplicate").length, "duplicate"],
    [mine.filter((p) => p.kind === "conflict").length, "contradiction"],
    [a.stale.length, "stale line"],
  ] as const;
  const total = parts.reduce((n, [k]) => n + k, 0);
  if (!total) return "";
  updateCache(root, (x) => {
    x.hintAt = new Date().toISOString();
  });
  const what = parts.filter(([k]) => k).map(([k, w]) => `${k} ${w}${k === 1 ? "" : "s"}`);
  return `CLAUDE.md has ${total} issue${total === 1 ? "" : "s"} (${what.join(", ")}). Run /tidy when convenient.`;
}

const capped = (items: string[], max = 8) => (items.length > max ? [...items.slice(0, max), `(+${items.length - max} more)`] : items);

/** The full report for the curate tool: numbered, each item with its exact edit. */
export function curate(root: string): string {
  const a = analyze(root);
  const sec: [string, string[]][] = [];
  const edit = (l: Line) => `${l.file}:${l.line}`;
  const dup = a.pairs.filter((p) => p.kind === "duplicate");
  sec.push([
    "Duplicates",
    dup.map((p) =>
      p.a.rule && p.b.rule
        ? `${p.a.ref} ${q(p.a.text)} repeats ${p.b.ref} ${q(p.b.text)}. forget ${p.b.rule}.`
        : p.memory
          ? `${p.a.ref} ${q(p.a.text)} repeats rule ${p.b.ref}. CLAUDE.md already says it: forget ${p.b.rule}.`
          : `${p.b.ref} ${q(p.b.text)} repeats ${p.a.ref} ${q(p.a.text)}. Edit ${p.b.ref.split(":")[0]}: delete that line (keep ${p.a.ref}).`,
    ),
  ]);
  sec.push([
    "Contradictions",
    a.pairs
      .filter((p) => p.kind === "conflict")
      .map((p) =>
        p.a.rule
          ? `${p.a.ref} ${q(p.a.text)} vs ${p.b.ref} ${q(p.b.text)}. Ask the user which holds; update_rule status "retired" on the other.`
          : p.memory
            ? `${p.a.ref} ${q(p.a.text)} vs rule ${p.b.ref} ${q(p.b.text)}. Ask the user which holds: Edit ${p.a.ref} to match the rule, or update_rule/forget ${p.b.rule}.`
            : `${p.a.ref} ${q(p.a.text)} vs ${p.b.ref} ${q(p.b.text)}. Ask the user which holds; Edit the other one (change or delete it).`,
      ),
  ]);
  sec.push(["Stale lines (the path is gone)", a.stale.map((s) => `${edit(s.l)} ${q(s.l.text)} names ${s.path}, which no longer exists${s.to ? ` (git shows it moved to ${s.to}: Edit the line to say so)` : ": Edit the line to the new path, or delete it"}.`)]);
  sec.push(["Belongs in scoped memory", a.scoped.map((s) => `${edit(s.l)} ${q(s.l.text)} is about ${s.path}. remember it with paths ["${s.path}/**"], then Edit ${s.l.file}: delete the line.`)]);
  sec.push(["Temporary lines", a.temp.map((l) => `${edit(l)} ${q(l.text)} looks temporary. remember it with an expires, then Edit ${l.file}: delete the line.`)]);
  sec.push(["Rules that never came up", a.retire.map((x) => `[${x.r.id}] ${q(scrub(x.r.text, contextFor(root)).text)} was saved ${x.days} days ago and was never surfaced. Retire it? If the user agrees: update_rule id ${x.r.id} status "retired".`)]);
  sec.push(["Related, maybe merge", a.pairs.filter((p) => p.kind === "related" && !p.memory).map((p) => `${p.a.ref} ${q(p.a.text)} and ${p.b.ref} ${q(p.b.text)} overlap. Merge them if they say one thing.`)]);
  let n = 0;
  const out = sec.filter(([, items]) => items.length).map(([title, items]) => `${title}:\n${capped(items).map((s) => (s.startsWith("(+") ? s : `${++n}. ${s}`)).join("\n")}`);
  const head = `Checked ${a.files} instruction file${a.files === 1 ? "" : "s"}, ${a.lines} lines.`;
  return out.length ? `${head}\n${out.join("\n")}\nPropose each change to the user one at a time.` : `${head} Nothing to tidy.`;
}

/** Expired, retired and superseded rules ended over 90 days ago are dropped from rules.json (the audit log keeps them). */
export function prune(root: string): string[] {
  const old = (r: Rule) => ["expired", "retired", "superseded"].includes(r.status) && !!r.ended && Date.now() - Date.parse(r.ended.at) > PRUNE_AFTER_DAYS * DAY;
  const store = load(root);
  if (store.readOnly || !store.rules.some(old)) return [];
  const res = mutate(root, (rules) => ({ rules: rules.filter((r) => !old(r)), value: rules.filter(old).map((r) => r.id) }));
  audit(root, { event: "prune", removed: res.value, olderThanDays: PRUNE_AFTER_DAYS });
  return res.value;
}
