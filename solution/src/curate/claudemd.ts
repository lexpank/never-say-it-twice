// The project's CLAUDE.md files: which ones, and the instruction lines in them (list items and prose sentences).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { memoryPaths } from "../store/paths.ts";
import { waitBudget, withLock } from "../store/lock.ts";
import { persist } from "../store/persist.ts";
import type { Rule } from "../store/schema.ts";
import { containsKnown, contextFor, scrub } from "../secrets/scrub.ts";
import plugin from "../../.claude-plugin/plugin.json" with { type: "json" };
import { once } from "../util/memo.ts";

/** `raw` is the line as written in the file (scrubbed), so it works as an Edit old_string; `part` is the one sentence of a prose line that holds several. */
export type Line = { file: string; line: number; text: string; raw: string; part?: string };

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "vendor", "coverage", "target", "venv", "__pycache__"]);
const MAX_FILES = 40;
export const MAX_LINES = 400; // the line-against-line checks grow with the square of this

/** CLAUDE.md and .claude/rules/*.md files are instructions; CLAUDE.local.md is personal and never matches. */
export const isInstructionFile = (rel: string) => /(^|\/)CLAUDE\.md$/.test(rel) || /^\.claude\/rules\/.+\.md$/.test(rel);

const isFile = (p: string) => {
  try {
    return statSync(p).isFile(); // follows a symlink; a link to a folder is not a file
  } catch {
    return false;
  }
};

/** Project-relative paths of the instruction files, 3 folder levels deep, without the usual big folders. */
export function findFiles(root: string): string[] {
  const out: string[] = [];
  let visited = 0;
  const walk = (rel: string, depth: number) => {
    if (visited++ > 1500) return;
    let ents;
    try {
      ents = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === "CLAUDE.md" && (e.isFile() || (e.isSymbolicLink() && isFile(join(root, r))))) out.push(r);
      else if (e.isDirectory() && depth < 3 && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) walk(r, depth + 1);
    }
  };
  walk("", 0);
  if (existsSync(join(root, ".claude", "CLAUDE.md"))) out.push(".claude/CLAUDE.md");
  try {
    for (const n of readdirSync(join(root, ".claude", "rules"))) if (n.endsWith(".md")) out.push(`.claude/rules/${n}`);
  } catch {
    /* no rules folder */
  }
  // the files Claude loads at the start come first, so the cap never drops them in a big monorepo
  const first = (f: string) => (f === "CLAUDE.md" || f.startsWith(".claude/") ? 0 : 1);
  return out.sort((a, b) => first(a) - first(b) || (a < b ? -1 : 1)).slice(0, MAX_FILES);
}

const clean = (s: string) =>
  s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
const nWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Instruction lines of one file. Skipped: headings, code fences, front matter, comments, tables, the work-log section. */
export function parseLines(md: string, file = ""): Line[] {
  const out: Line[] = [];
  let fence = "";
  let log = false; // inside <work-log>…</work-log>
  let logLevel = 0; // inside a "Work log" heading's section
  let comment = false;
  let front = false;
  md.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    if (i === 0 && t === "---") return void (front = true);
    if (front) return void (front = t !== "---");
    const f = /^(```|~~~)/.exec(t);
    if (fence) return void (f && t.startsWith(fence) && (fence = ""));
    if (f) return void (fence = f[1]!);
    if (/<work-log>/.test(t)) return void (log = !/<\/work-log>/.test(t));
    if (log) return void (log = !/<\/work-log>/.test(t));
    if (comment) return void (comment = !t.includes("-->"));
    if (t.startsWith("<!--")) return void (comment = !t.includes("-->"));
    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) {
      if (/work.?log/i.test(h[2]!)) logLevel = h[1]!.length;
      else if (logLevel && h[1]!.length <= logLevel) logLevel = 0;
      return;
    }
    if (logLevel || !t || t.startsWith("|") || t.startsWith(">") || /^([-*_]\s*){3,}$/.test(t)) return;
    const li = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(t);
    if (li) {
      const text = clean(li[1]!);
      if (nWords(text) >= 2) out.push({ file, line: i + 1, text, raw: t });
      return;
    }
    const parts = t.split(/(?<=[.!?])\s+/);
    for (const s of parts) {
      const text = clean(s);
      if (nWords(text) >= 3) out.push({ file, line: i + 1, text, raw: t, ...(parts.length > 1 ? { part: s } : {}) });
    }
  });
  return out;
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

/** Identity of an instruction line: the sha1 of its words (case, spacing, punctuation and bullets ignored), so a move keeps it and any rewording ends it. A `backticked` span is kept as written: `rm -rf /` is not `rm -rf`. */
export const lineHash = (text: string) =>
  createHash("sha1").update(text.split(/(`[^`]*`)/).map((p, i) => (i % 2 ? p : p.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim())).join("|")).digest("hex");

/** Where a promoted rule's source line is now: a loaded instruction line with the same hash, or undefined when none says it any more. */
export function sourceLine(root: string, r: Rule): Line | undefined {
  return r.source ? loadedLines(root).find((l) => l.hash === r.source!.hash) : undefined;
}

/** Split on commas that are not inside {a,b}: "src/**\/*.{ts,tsx}, lib/**" is two globs. */
const splitOutsideBraces = (s: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    depth += c === "{" ? 1 : c === "}" ? -1 : 0;
    if (c === "," && depth <= 0) (out.push(cur), (cur = ""));
    else cur += c;
  }
  return [...out, cur];
};

/**
 * The `paths:` globs in a .claude/rules/*.md front matter (a list, an inline list or a comma-separated line), undefined without the key, [] for an empty list (the file then applies everywhere).
 * shortcut: a flat `paths:` key only (no nested YAML), upgrade if rules files need more.
 */
export function frontPaths(root: string, file: string): string[] | undefined {
  if (!file.startsWith(".claude/rules/")) return undefined;
  try {
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(root, file), "utf8"));
    const lines = m?.[1]!.split(/\r?\n/) ?? [];
    const at = lines.findIndex((l) => /^paths\s*:/.test(l));
    if (at < 0) return undefined;
    const inline = lines[at]!.replace(/^paths\s*:/, "").trim();
    const items = inline ? splitOutsideBraces(inline.replace(/^\[|\]$/g, "")) : lines.slice(at + 1).filter((l) => !/^\s*#/.test(l)).filter((l, i, a) => a.slice(0, i + 1).every((x) => /^\s*-\s/.test(x))).map((l) => l.replace(/^\s*-\s*/, ""));
    return items.map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  } catch {
    return undefined;
  }
}

/** Lines whose rules apply: those Claude loads at the start, and those of a rules file scoped by `paths:` (scoped to those paths). */
export const appliesHere = (root: string, file: string) => loadedAtStart(root, file) || !!frontPaths(root, file); // [] is truthy: an empty `paths:` list applies everywhere

/** The loaded instruction lines with their hashes: one scan, each file's `paths:` check once. */
function loadedLines(root: string): (Line & { hash: string })[] {
  const ok = new Map<string, boolean>();
  return scan(root).lines.filter((l) => ok.get(l.file) ?? (ok.set(l.file, appliesHere(root, l.file)), ok.get(l.file))).map((l) => ({ ...l, hash: lineHash(l.part ?? l.text) }));
}

/** What a rule laid over by its source says when the source went. */
export const sourceGoneWhy = (r: Rule) => `source line in ${r.source!.file} changed or was removed`;

/** A promoted CLAUDE.md rule whose line is not in this checkout reads as retired here: it denies and counts nothing; one from a rules file holds where that file's `paths:` say now. rules.json is never changed for it (another branch may still have the line). */
export function overlaySource(root: string, rules: Rule[]): Rule[] {
  let lines: Map<string, Line> | undefined;
  for (const r of rules) {
    if (!r.source || r.status !== "active") continue;
    try {
      lines ??= new Map(loadedLines(root).map((l) => [l.hash, l]));
      const l = lines.get(r.source.hash);
      if (!l) (r.status = "retired"), (r.ended = { at: new Date().toISOString(), why: sourceGoneWhy(r) });
      else if (r.id.startsWith("md_")) {
        // the line's rules file as it is now: a changed or removed `paths:` changes where the stored rule holds
        const { within: _, ...scope } = r.scope;
        const now = frontPaths(root, l.file);
        r.scope = now?.length ? { ...scope, within: now } : scope;
      }
    } catch {
      /* cannot tell: the rule stays */
    }
  }
  return rules;
}

type Cache = { key?: string; lines?: Line[]; /** virtual rules derived from the lines (enforce/mdrules.ts) */ md?: Rule[]; hintAt?: string; hintKey?: string; /** when this machine first scanned: retire candidates count from here */ since?: string };
/** In the project's memory folder; a project without one keeps it in the plugin data folder (when set), so the scan is not redone on every hook. */
const cacheFile = (root: string) => {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  return !data || existsSync(memoryPaths(root).dir) ? join(memoryPaths(root).state, "curate.json") : join(data, `curate-${createHash("sha1").update(root).digest("hex").slice(0, 16)}.json`);
};

export function readCache(root: string): Cache {
  try {
    return JSON.parse(readFileSync(cacheFile(root), "utf8")) as Cache;
  } catch {
    return {};
  }
}

/** Only where the project already has a memory folder or there is a plugin data folder: a plain project gets no files from a scan. */
export function updateCache(root: string, fn: (c: Cache) => void): void {
  const file = cacheFile(root);
  if (!process.env.CLAUDE_PLUGIN_DATA && !existsSync(memoryPaths(root).dir)) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    withLock(
      `${file}.lock`,
      () => {
        const c = readCache(root);
        fn(c);
        persist(root, "curate", file, c);
      },
      waitBudget(800, 0), // a cache: in a hook one try, never a wait
    );
  } catch {
    /* a cache; the next scan redoes it */
  }
}

/** All instruction lines (secrets scrubbed), cached by the files' mtimes in state/curate.json. */
export const scan = (root: string) => once(`scan:${root}`, () => scanFiles(root));
function scanFiles(root: string): { files: string[]; lines: Line[] } {
  const files = findFiles(root);
  const key = [`v3@${plugin.version}`, ...files
    .map((f) => {
      try {
        const st = statSync(join(root, f));
        return `${f}:${st.mtimeMs}:${st.size}`;
      } catch {
        return `${f}:?`;
      }
    })]
    .join("|");
  const c = readCache(root);
  if (c.key === key && c.lines) return { files, lines: c.lines };
  const ctx = contextFor(root);
  const lines = files
    .flatMap((f) => {
      try {
        return parseLines(readFileSync(join(root, f), "utf8"), f);
      } catch {
        return [];
      }
    })
    .filter((l) => ![l.text, l.raw, l.part].some((t) => t && containsKnown(t, ctx))) // a line holding a .env value is not kept, and so never becomes a rule
    .map((l) => ({ ...l, text: scrub(l.text, ctx).text, raw: scrub(l.raw, ctx).text, ...(l.part ? { part: scrub(l.part, ctx).text } : {}) }));
  updateCache(root, (x) => {
    x.key = key;
    x.lines = lines;
    delete x.md;
  });
  return { files, lines };
}
