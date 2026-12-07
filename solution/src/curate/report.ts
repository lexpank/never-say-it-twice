// The curator: what is untidy in the CLAUDE.md files and in memory, as exact proposed edits. The plugin never edits
// CLAUDE.md itself; Claude's Edit does, and the user accepts each one.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { compare, NEG_LINE, prep, type Kind, type Prep } from "./compare.ts";
import { isInstructionFile, MAX_LINES, parseLines, readCache, scan, updateCache, type Line } from "./claudemd.ts";
import { load, mutate } from "../store/store.ts";
import type { Rule } from "../store/schema.ts";
import { readStats, violationCount } from "../state/stats.ts";
import { contextFor, scrub, scrubClip, type ScrubContext } from "../secrets/scrub.ts";
import { pathsIn } from "../recall/glob.ts";
import { anchorMissing, fixedPrefix } from "../lifecycle/anchors.ts";
import { git, hasGit, lsFiles, newG, renamedTo, renames } from "../lifecycle/git.ts";
import { memoryPaths, projectRoot, relInside } from "../store/paths.ts";
import { audit } from "../util/log.ts";
import { context, type HookOutput } from "../hooks/io.ts";
import { basename } from "node:path";

const DAY = 864e5;
export const RETIRE_AFTER_DAYS = 60;
export const PRUNE_AFTER_DAYS = 90;

/** A CLAUDE.md line or a remembered rule, as the other side of a hit. */
export type Ref = { ref: string; text: string; rule?: string };
export type Hit = { kind: "duplicate" | "conflict"; other: Ref };

const q = (t: string) => `"${scrubClip(t, 120, projectRoot())}"`;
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
export function hitsFor(root: string, text: string, lines: Line[], rules: Rule[], skip?: (l: Line) => boolean, why?: string): Hit[] {
  const p = prep(text, why);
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

/** The "Conflicts:" / "Duplicates:" part of a remember or update_rule reply; "" when nothing collides. `id` is the rule just saved. */
export function conflictsSection(root: string, id: string, text: string, why: string | undefined, others: Rule[]): string {
  let hits: Hit[];
  try {
    hits = hitsFor(root, text, scan(root).lines, others.filter(live), undefined, why).slice(0, 3);
  } catch {
    return ""; // a check must never cost the save
  }
  const lines: string[] = [];
  for (const [kind, head] of [["conflict", "Conflicts:"], ["duplicate", "Duplicates:"]] as const) {
    const mine = hits.filter((h) => h.kind === kind);
    if (!mine.length) continue;
    lines.push(head);
    for (const { other: o } of mine) {
      const say = kind === "conflict" ? `may contradict the new rule ${id}` : "says the same";
      const act = o.rule
        ? kind === "conflict"
          ? `Check with the user; if the new rule replaces it, call update_rule with id ${o.rule} and status "retired".`
          : `Keep one: call forget for the one that is not needed (id ${o.rule}).`
        : kind === "conflict"
          ? "Check with the user, then replace that line (Edit)."
          : `CLAUDE.md already says this (${o.ref}); kept as the record of who/when/why; it won't be briefed twice.`;
      lines.push(`- ${o.ref} ${q(o.text)} ${say}. ${act}`);
    }
  }
  return lines.join("\n");
}

/** Claude Code loads these at the start: the root CLAUDE.md, .claude/CLAUDE.md and rules files without a `paths:` condition. A nested CLAUDE.md or a scoped rules file may never have been read. */
export function loadedAtStart(root: string, file: string): boolean {
  if (file === "CLAUDE.md" || file === ".claude/CLAUDE.md") return true;
  if (!file.startsWith(".claude/rules/")) return false;
  try {
    return !/^---\r?\n(?:(?!---)[\s\S])*?\bpaths\s*:/.test(readFileSync(join(root, file), "utf8"));
  } catch {
    return false;
  }
}

/** Ids of rules whose text repeats a CLAUDE.md line that Claude Code loads at the start: it already has that line, so briefing and prompt recall skip them. Uses the cached scan. */
export function inClaudeMd(root: string, rules: Rule[]): Set<string> {
  try {
    const lines = scan(root).lines.filter((l) => loadedAtStart(root, l.file)).map((l) => prep(l.text));
    return new Set(rules.filter((r) => { const p = prep(r.text); return lines.some((l) => compare(p, l) === "duplicate"); }).map((r) => r.id));
  } catch {
    return new Set();
  }
}

/** PostToolUse on Edit/Write of an instruction file: does a line the edit added repeat or contradict another line or a rule? */
export function afterEdit(root: string, input: Record<string, unknown>): HookOutput | undefined {
  const file = typeof input.file_path === "string" ? relInside(root, input.file_path) : undefined;
  if (!file || !isInstructionFile(file)) return;
  const ctx = contextFor(root);
  const before = readCache(root).lines; // the file as scanned before this edit; scan() below refreshes it
  const texts = (xs: unknown[]) => new Set(xs.filter((x): x is string => typeof x === "string").flatMap((x) => parseLines(x).map((l) => scrub(l.text, ctx).text)));
  const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
  // Added = lines the edit brought in: an Edit's new_string minus its old_string, a Write's content minus the cached file.
  const gone = typeof input.content === "string" ? new Set((before ?? []).filter((l) => l.file === file).map((l) => l.text)) : texts([input.old_string, ...edits.map((e) => e.old_string)]);
  const mine = new Set([...texts([input.new_string, input.content, ...edits.map((e) => e.new_string)])].filter((t) => !gone.has(t)));
  if (!mine.size) return;
  const { lines } = scan(root); // reads the file as it is now
  const rules = load(root).rules.filter(live);
  const seen = new Set<string>();
  const notes: string[] = [];
  for (const l of lines.filter((x) => x.file === file && mine.has(x.text))) {
    for (const h of hitsFor(root, l.text, lines, rules, (o) => o.file === l.file && o.line === l.line)) {
      const pair = [`${file}:${l.line}`, h.other.ref].sort().join("|"); // two added lines that clash are told once
      if (seen.has(pair)) continue;
      seen.add(pair);
      notes.push(`${file}:${l.line} ${q(l.text)} ${h.kind === "conflict" ? "may now contradict" : "now repeats"} ${h.other.ref} ${q(h.other.text)}`);
    }
  }
  if (!notes.length) return;
  const more = notes.length > 3 ? ` (+${notes.length - 3} more)` : "";
  return context("PostToolUse", `never-say-it-twice: ${notes.slice(0, 3).join("; ")}${more}. Check with the user which holds, then edit or delete the other line (or update_rule/forget if it is a remembered rule).`);
}

type Pair = { a: Ref; b: Ref; la?: Line; lb?: Line; kind: Kind; memory?: boolean };
type Analysis = { files: number; lines: number; pairs: Pair[]; stale: { l: Line; path: string; to?: string }[]; scoped: { l: Line; path: string }[]; temp: Line[]; retire: { r: Rule; days: number }[] };

// Only these count as temporary; "currently" or a bare "until" is how permanent rules are worded too.
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
const TEMP = new RegExp(`\\bfor now\\b|\\btemporar(?:y|ily)\\b|\\buntil\\s+(?:the\\s+)?(?:\\d{4}-\\d{2}-\\d{2}|${MONTH}\\b)|\\buntil\\b.*\\b(?:is fixed|lands|ships|merges)\\b`, "i");
const FRAMEWORK = /^[A-Z]\w*\.js$/; // Next.js, Node.js: a name, not a file

/** The folder two or more paths share ("packages/web", "packages/api" -> "packages"), "" when none. */
const commonDir = (dirs: string[]) => {
  const segs = dirs.map((d) => d.split("/"));
  let n = 0;
  while (segs.every((x) => x[n] !== undefined && x[n] === segs[0]![n]) && n < segs[0]!.length) n++;
  return segs[0]!.slice(0, n).join("/");
};

function analyze(root: string): Analysis {
  const { files, lines } = scan(root);
  const store = load(root);
  const rules = store.readOnly ? [] : store.rules.filter(live);
  const ctx = contextFor(root);
  const pl = lines.map((l) => prep(l.text));
  const pr = rules.map((r) => prep(r.text));
  const pairs: Pair[] = [];
  const n = Math.min(lines.length, MAX_LINES); // only the line-against-line loop grows with the square
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < n && i < n; j++) {
      const kind = compare(pl[i]!, pl[j]!);
      if (kind) pairs.push({ a: lineRef(lines[i]!), b: lineRef(lines[j]!), la: lines[i]!, lb: lines[j]!, kind });
    }
    for (let j = 0; j < rules.length; j++) {
      const kind = compare(pl[i]!, pr[j]!);
      // A rule that repeats a CLAUDE.md line is kept as its record, not a tidy item.
      if (kind === "conflict") pairs.push({ a: lineRef(lines[i]!), b: ruleRef(rules[j]!, ctx), la: lines[i]!, kind, memory: true });
    }
  }
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const kind = ruleKind(rules[i]!, pr[i]!, rules[j]!, pr[j]!);
      if (kind) pairs.push({ a: ruleRef(rules[i]!, ctx), b: ruleRef(rules[j]!, ctx), kind, memory: true });
    }
  }

  // Paths in a line: a file path (has an extension) or a folder written with a trailing slash. Relative to the root or to the file's folder.
  // A bare name ("yarn.lock") only counts when git saw such a file go away; a line that negates it ("never commit yarn.lock") is skipped.
  const stale: Analysis["stale"] = [];
  const scoped: Analysis["scoped"] = [];
  const g = newG(root);
  let ren: [string, string][] | undefined;
  let lost: Set<string> | undefined;
  const wasTracked = (name: string) => {
    if (!lost) {
      const out = hasGit(g) ? git(g, ["log", "--diff-filter=D", "--name-only", "--format=", "-n", "200"])?.out : "";
      const now = new Set((hasGit(g) ? (lsFiles(g) ?? []) : []).map((f) => basename(f)));
      lost = new Set((out ?? "").split("\n").filter(Boolean).map((f) => basename(f)).filter((f) => !now.has(f)));
    }
    return lost.has(name);
  };
  for (const l of lines) {
    const dirs: string[] = [];
    for (const p of pathsIn(l.text)) {
      if (/[*?{[]/.test(p) || /^https?:/.test(p) || FRAMEWORK.test(p)) continue;
      if (!p.includes("/") && !wasTracked(p)) continue;
      const firm = /\.\w{1,5}$/.test(p) || p.endsWith("/");
      const rel = fixedPrefix(p);
      const near = join(dirname(l.file), rel).replace(/^\.\//, "");
      if (firm && anchorMissing(root, rel) && anchorMissing(root, near)) {
        if (NEG_LINE.test(l.text)) continue;
        ren ??= hasGit(g) ? renames(g) : [];
        stale.push({ l, path: p, to: renamedTo(ren, rel) });
      } else if (rel.includes("/") && (!l.file.includes("/") || l.file === ".claude/CLAUDE.md")) {
        try {
          if (anchorMissing(root, rel) === false && statSync(join(root, rel)).isDirectory()) dirs.push(rel);
        } catch {
          /* gone between the two checks */
        }
      }
    }
    const common = dirs.length && dirs.length < 3 ? commonDir(dirs) : ""; // a line naming 3 or more folders is about none of them
    if (common) scoped.push({ l, path: common });
  }
  const since = readCache(root).since;
  if (!since) updateCache(root, (x) => void (x.since ??= new Date().toISOString()));
  const from = Date.parse(since ?? "") || Date.now();
  const stats = readStats(root);
  const retire = rules
    .filter((r) => r.status === "active" && (r.scope.paths?.length || r.scope.commands?.length) && (stats[r.id]?.surfaced ?? 0) === 0 && !violationCount(stats[r.id]))
    .map((r) => ({ r, days: Math.floor((Date.now() - Math.max(Date.parse(r.when), from)) / DAY) }))
    .filter((x) => x.days >= RETIRE_AFTER_DAYS);
  return { files: files.length, lines: lines.length, pairs, stale, scoped, temp: lines.filter((l) => TEMP.test(l.text)), retire };
}

/** One line for SessionStart: CLAUDE.md issues, only when they changed since the last hint and at most once a day, and only where the project has a memory folder to remember that in. */
export function hint(root: string): string {
  if (!existsSync(memoryPaths(root).dir)) return "";
  const c = readCache(root);
  if (c.hintAt && Date.now() - Date.parse(c.hintAt) < DAY) return "";
  const a = analyze(root);
  const mine = a.pairs.filter((p) => p.la);
  const dup = mine.filter((p) => p.kind === "duplicate");
  const con = mine.filter((p) => p.kind === "conflict");
  const parts = [[dup.length, "duplicate"], [con.length, "contradiction"], [a.stale.length, "stale line"]] as const;
  const total = parts.reduce((n, [k]) => n + k, 0);
  const key = total ? createHash("sha1").update([...dup, ...con].map((p) => `${p.kind}|${p.a.text}|${p.b.text}`).concat(a.stale.map((s) => s.l.raw)).join("\n")).digest("hex").slice(0, 12) : "";
  if (key === (c.hintKey ?? "")) return "";
  updateCache(root, (x) => {
    x.hintKey = key;
    if (total) x.hintAt = new Date().toISOString();
  });
  if (!total) return "";
  const what = parts.filter(([k]) => k).map(([k, w]) => `${k} ${w}${k === 1 ? "" : "s"}`);
  return `CLAUDE.md has ${total} issue${total === 1 ? "" : "s"} (${what.join(", ")}). Run /tidy when convenient.`;
}

const capped = (items: string[], max = 8) => (items.length > max ? [...items.slice(0, max), `(+${items.length - max} more)`] : items);

// A CLAUDE.md line as an Edit target: the raw text as written in the file, never shortened.
const Q = (l: Line) => `"${l.part ?? l.raw}"`;
const at = (l: Line) => `${l.file}:${l.line}`;
const what = (l: Line) => (l.part ? `the sentence ${Q(l)} from line ${l.line}` : `the line ${Q(l)}`);

/** The full report for the curate tool: numbered, each item with its exact edit. */
export function curate(root: string): string {
  const a = analyze(root);
  const sec: [string, string[]][] = [];
  const pairs = (kind: Kind) => a.pairs.filter((p) => p.kind === kind);
  sec.push([
    "Duplicates",
    pairs("duplicate").map((p) =>
      p.a.rule && p.b.rule
        ? `${p.a.ref} ${q(p.a.text)} repeats ${p.b.ref} ${q(p.b.text)}. forget ${p.b.rule}.`
        : p.memory
          ? `${p.a.ref} ${q(p.a.text)} repeats rule ${p.b.ref}. CLAUDE.md already says it: forget ${p.b.rule}.`
          : `${at(p.lb!)} ${q(p.b.text)} repeats ${p.a.ref} ${q(p.a.text)}. Edit ${p.lb!.file}: delete ${what(p.lb!)} (keep ${p.a.ref}).`,
    ),
  ]);
  const clash = (p: Pair) =>
    p.a.rule
      ? `${p.a.ref} ${q(p.a.text)} may contradict ${p.b.ref} ${q(p.b.text)}. Ask the user which holds; update_rule status "retired" on the other.`
      : p.memory
        ? `${at(p.la!)} ${Q(p.la!)} may contradict rule ${p.b.ref} ${q(p.b.text)}. Ask the user which holds: Edit that line to match the rule, or update_rule/forget ${p.b.rule}.`
        : `${at(p.la!)} ${Q(p.la!)} may contradict ${at(p.lb!)} ${Q(p.lb!)}. Check with the user, then Edit the one that no longer holds.`;
  sec.push(["Contradictions", pairs("conflict").map((p) => clash(p))]);
  sec.push(["Stale lines (the path is gone)", a.stale.map((s) => `${at(s.l)} ${Q(s.l)} names ${s.path}, which no longer exists${s.to ? ` (git shows it moved to ${s.to}: Edit the line to say so)` : ": Edit the line to the new path, or delete it"}.`)]);
  sec.push(["Belongs in scoped memory", a.scoped.map((s) => `${at(s.l)} ${Q(s.l)} is about ${s.path}. remember it with paths ["${s.path}/**"], then Edit ${s.l.file}: delete ${what(s.l)}.`)]);
  sec.push(["Temporary lines", a.temp.map((l) => `${at(l)} ${Q(l)} looks temporary. remember it with an expires, then Edit ${l.file}: delete ${what(l)}.`)]);
  sec.push(["Rules that never came up", a.retire.map((x) => `[${x.r.id}] ${q(scrub(x.r.text, contextFor(root)).text)} was saved ${x.days} days ago and was never surfaced. Retire it? If the user agrees: update_rule id ${x.r.id} status "retired".`)]);
  let n = 0;
  const out = sec.filter(([, items]) => items.length).map(([title, items]) => `${title}:\n${capped(items).map((s) => (s.startsWith("(+") ? s : `${++n}. ${s}`)).join("\n")}`);
  const cut = a.lines > MAX_LINES ? ` Line-against-line checks covered the first ${MAX_LINES} lines only.` : "";
  const head = `Checked ${a.files} instruction file${a.files === 1 ? "" : "s"}, ${a.lines} lines.${cut}`;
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
