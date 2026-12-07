// The lifecycle sweep: which rules have ended (expiry condition met) or gone stale (an anchor is gone), and
// which stale ones are fine again. Git or file trouble means "unknown": the rule is left as it is.
// Expiries are knowledge and go into rules.json. Stale is a verdict about this checkout's files (it flips with every
// branch switch), so it lives in the gitignored state/lifecycle.json and is laid over the rules when they are loaded.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { load, mutate, readStore, writeLife } from "../store/store.ts";
import { readLife, type Life } from "../store/lifestate.ts";
import { updateStats } from "../state/stats.ts";
import { memoryPaths, projectRoot, relInside } from "../store/paths.ts";
import type { Expiry, Rule, Status } from "../store/schema.ts";
import { sourceGoneWhy, sourceLine } from "../curate/claudemd.ts";
import { matchOf } from "../enforce/match.ts";
import { matchesGlob } from "../recall/glob.ts";
import { contextFor, scrub, scrubClip } from "../secrets/scrub.ts";
import { audit } from "../util/log.ts";
import { anchorMissing, fixedPrefix, pathGone } from "./anchors.ts";
import { branchTips, defaultBranch, hasGit, holdsWork, isAncestor, lsFiles, mergedInto, newG, reflogTip, renamedTo, renames, type G, type Tip } from "./git.ts";

export type Change = { id: string; text: string; from: Status; to: "active" | "expired" | "stale"; why: string };
type Verdict = { status: "active" | "expired" | "stale"; why: string };

type Ctx = {
  root: string;
  g: G;
  git: boolean;
  now: Date;
  life: Life;
  moves: [string, string][];
  notes: string[];
  def?: { name: string; sha: string } | undefined;
  defDone?: boolean;
  files?: { files: string[]; complete: boolean; skipped?: string[] } | undefined;
  filesDone?: boolean;
  ren?: [string, string][];
  tips?: Map<string, Tip> | undefined;
  tipsDone?: boolean;
  /** Refs merged into a commit, by that commit's sha: one git call serves every branch rule. */
  sets: Map<string, Set<string> | undefined>;
  squash: Record<string, boolean>;
};

const hasWild = (p: string) => /[*?{[]/.test(p);

/** Files under root for glob checks without git: depth 6, no node_modules or .git. complete = nothing was cut off or unreadable. */
function walk(root: string, dir = "", depth = 0, out: { files: string[]; complete: boolean } = { files: [], complete: true }) {
  if (depth > 6 || out.files.length > 20_000) return (out.complete = false), out;
  try {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(root, rel, depth + 1, out);
      else out.files.push(rel);
    }
  } catch {
    out.complete = false; // unreadable folder: a missing match proves nothing
  }
  return out;
}

function filesOf(c: Ctx): Ctx["files"] {
  if (!c.filesDone) {
    c.filesDone = true;
    const l = c.git ? lsFiles(c.g, ["-co", "-t"]) : undefined; // -t: "S" marks a sparse-checkout file that is not checked out
    // out of budget with git not answering is a timeout, not "no git": the walk would be a guess
    c.files = c.git ? l && { files: l.map((e) => e.slice(2)), skipped: l.filter((e) => e.startsWith("S ")).map((e) => e.slice(2)), complete: true } : Date.now() >= c.g.deadline ? undefined : walk(c.root);
  }
  return c.files;
}

/** "unknown" when it can't be told (incomplete listing, timeout). Gone = not in the working tree (an index entry of a deleted file doesn't count). */
function fileGone(c: Ctx, path: string): boolean | "unknown" {
  const fixed = fixedPrefix(path);
  if (fixed && relInside(c.root, fixed) === undefined) return "unknown"; // outside the project: not ours to judge
  if (!hasWild(path)) return pathGone(join(c.root, path)) ?? "unknown";
  const l = filesOf(c);
  if (!l) return "unknown";
  const there = (fs: string[]) => fs.some((f) => matchesGlob(f, path) && existsSync(join(c.root, f)));
  if (there(l.files)) return false;
  if (l.skipped?.some((f) => matchesGlob(f, path))) return "unknown"; // listed but not checked out (sparse checkout)
  const fp = fixedPrefix(path);
  let all = l.files;
  if (c.git) {
    // ignored files are not listed above but are there: ask for them only now, and only under the glob's fixed folder
    const ign = lsFiles(c.g, ["-o", "-i"], fp);
    if (!ign) return "unknown";
    if (there(ign)) return false;
    all = [...all, ...ign];
  }
  // A listed entry that is a folder on disk (symlinked folder, submodule) hides files the listing cannot show.
  const folder = (f: string) => {
    try {
      return statSync(join(c.root, f)).isDirectory();
    } catch {
      return false;
    }
  };
  if (all.some((f) => (!fp || f === fp || fp.startsWith(f + "/") || f.startsWith(fp + "/")) && folder(f))) return "unknown";
  return l.complete && !/(^|\/)(node_modules|\.git)(\/|$)/.test(path) ? true : "unknown";
}

const setOf = (c: Ctx, sha: string) => {
  if (!c.sets.has(sha)) c.sets.set(sha, mergedInto(c.g, sha));
  return c.sets.get(sha);
};

/** Does the default branch hold the branch's work (squash or rebase merge)? Cached by (tip, default sha). */
function squashed(c: Ctx, def: string, tip: string, base: string): boolean | undefined {
  if (def === base) return false; // the default branch has not moved since the rule was saved: nothing can be merged
  const key = `${tip}|${def}`;
  const hit = c.life.squash[key] ?? c.squash[key];
  if (hit !== undefined) return (c.squash[key] = hit);
  const v = holdsWork(c.g, def, tip);
  if (v !== undefined) c.squash[key] = v;
  return v;
}

/**
 * merged = the branch has work of its own and the default branch has it; open = not (yet); waiting = the branch was
 * never seen (and the default branch has not moved); unresolved = gone, never traced, but the default branch moved; lost = it was seen, is gone and was not merged. undefined = git can't say. Never "stale".
 */
function branchState(c: Ctx, e: Extract<Expiry, { type: "until-merged" }>): "merged" | "open" | "waiting" | "lost" | "unresolved" | undefined {
  if (!c.defDone) {
    c.defDone = true;
    c.def = defaultBranch(c.g);
  }
  if (!c.tipsDone) {
    c.tipsDone = true;
    c.tips = branchTips(c.g);
  }
  const def = c.def;
  if (!def || !c.tips) return undefined;
  // Rules saved before `base` existed take the default branch's sha when first seen.
  const base = e.base ?? (c.life.bases[e.branch] ??= def.sha);
  const t = c.tips.get(e.branch);
  if (t) {
    const nowork = setOf(c, base)?.has(t.ref); // at or behind where the rule was saved: a fresh branch
    const inDef = setOf(c, def.sha)?.has(t.ref);
    if (nowork === undefined || inDef === undefined) return undefined;
    if (nowork) return "open";
    c.life.tips[e.branch] = t.sha;
    const done = inDef || squashed(c, def.sha, t.sha, base);
    return done === undefined ? undefined : done ? "merged" : "open";
  }
  // Gone: work done and merged between sweeps leaves no seen tip, so recover it from the HEAD reflog.
  let seen = c.life.tips[e.branch];
  if (!seen) {
    const r = reflogTip(c.g, e.branch);
    if (r && isAncestor(c.g, r, base) === false) seen = r;
  }
  if (!seen) return def.sha === base ? "waiting" : "unresolved";
  const done = isAncestor(c.g, seen, def.sha) || squashed(c, def.sha, seen, base);
  return done === undefined ? undefined : done ? "merged" : "lost";
}

/** The expiry condition: a verdict when it ended, "ok" when it still holds, "unknown" when it can't be told. */
function checkExpiry(r: Rule, c: Ctx): Verdict | "ok" | "unknown" {
  const e = r.expires;
  if (!e || e.type === "manual") return "ok";
  if (e.type === "date") return Date.parse(e.at) < c.now.getTime() ? { status: "expired", why: `${e.at.slice(0, 10)} has passed` } : "ok";
  if (e.type === "until-file-gone") {
    const gone = fileGone(c, e.path);
    return gone === "unknown" ? "unknown" : gone ? { status: "expired", why: `${e.path} is gone` } : "ok";
  }
  if (!c.git) return "unknown";
  const s = branchState(c, e);
  if (s === "merged") return { status: "expired", why: `${e.branch} merged into ${c.def!.name}` };
  if (s === "lost")
    c.notes.push(`Branch ${e.branch} is gone and git can't show it merged, so "${short(r.text)}" [${r.id}] still applies. Ask the user whether ${e.branch} was merged; if so, update_rule id ${r.id} merged: true (the user approves it).`);
  if (s === "unresolved")
    c.notes.push(`Can't find branch ${e.branch} and ${c.def!.name} has new commits since the rule was saved, so "${short(r.text)}" [${r.id}] still applies. Ask the user whether ${e.branch} was merged; if so, update_rule id ${r.id} merged: true (the user approves it).`);
  return s === undefined ? "unknown" : "ok";
}

/** Where a branch rule stands right now, for update_rule merged: true. */
export function mergeState(root: string, e: Extract<Expiry, { type: "until-merged" }>) {
  const g = newG(root);
  const c: Ctx = { root, g, git: hasGit(g), now: new Date(), life: readLife(root), moves: [], notes: [], sets: new Map(), squash: {} };
  return { state: c.git ? branchState(c, e) : undefined, def: c.def?.name };
}

function checkAnchors(r: Rule, c: Ctx): Verdict | "ok" | "unknown" {
  const gone: string[] = [];
  let unknown = false;
  for (const a of r.anchors ?? []) {
    const m = anchorMissing(c.root, a);
    if (m === undefined) unknown = true;
    else if (m) {
      const path = a.split("#")[0]!;
      const to = a === path ? renamedTo((c.ren ??= [...c.moves, ...(c.git ? renames(c.g) : [])]), path) : undefined;
      gone.push(`${a} is gone${to ? `; git shows it renamed to ${to}` : ""}`);
    }
  }
  if (gone.length) return { status: "stale", why: scrubClip(gone.join("; "), 300, c.root, "") };
  return unknown ? "unknown" : "ok";
}

/** What should change for this active or stale rule? null = nothing. */
function evaluate(r: Rule, c: Ctx): Verdict | null {
  const e = checkExpiry(r, c);
  const ended = typeof e === "object" && e.status === "expired";
  const a = ended ? "ok" : checkAnchors(r, c);
  const v = ended ? e : typeof a === "object" ? a : null;
  if (v) return v.status === r.status ? null : v;
  // Nothing is wrong any more: a rule this checkout saw as stale comes back; one that could not be checked stays.
  return r.status === "stale" && e === "ok" && a === "ok" ? { status: "active", why: "what it points at is back" } : null;
}

export type SweepOpts = {
  /** Only these rules (a targeted sweep). */
  only?: (r: Rule) => boolean;
  /** Moves seen in the command (`mv a b`), as rename hints. */
  moves?: [string, string][];
  budgetMs?: number;
  /** Test only: runs between evaluating and committing, to race an edit against the sweep. */
  beforeCommit?: () => void;
};

/** The forbidden form a constraint states, for the rules that only blocked through their path scope: stored explicitly, or (none found) a reminder. */
const pathOnly = (r: Rule) => (r.status === "active" || r.status === "stale") && r.kind === "constraint" && !!r.scope.paths?.length && !r.enforce?.match;
// the scope is left out: it says where the rule is shown, and a template or command in the text is a stated form too
const found = (r: Rule) => matchOf({ ...r, scope: { ...r.scope, paths: undefined } });
const lowered = (r: Rule) => pathOnly(r) && r.enforce?.mode === "block" && !found(r);
function migrateScopeOnly(root: string, rules: Rule[]): string[] {
  if (!rules.some((r) => pathOnly(r) && (lowered(r) || found(r)))) return [];
  return mutate(root, (all) => {
    const low: Rule[] = [];
    for (const r of all) {
      if (!pathOnly(r)) continue;
      const m = found(r);
      if (m) r.enforce = { ...r.enforce, mode: r.enforce?.mode ?? "remind", match: m, derived: true };
      else if (r.enforce?.mode === "block") (r.enforce = { ...r.enforce, mode: "remind" }), low.push(r);
    }
    const notes = low.length ? [`${low.length} rule(s) named no forbidden action and only remind now (they blocked every edit in their folder; say what is forbidden with update_rule enforce.match to block again): ${low.map((r) => `[${r.id}] "${short(r.text)}"`).join("; ")}`] : [];
    return { rules: all, value: notes };
  }).value;
}

/** Promoted CLAUDE.md rules (S16): follow the line when it moved; when it is gone from this checkout say so once and forget its count. Nothing is retired in rules.json: the overlay (claudemd.ts) hides the rule here only. */
function checkSources(root: string): Change[] {
  const raw = readStore(memoryPaths(root)).rules.filter((r) => r.source && r.status === "active");
  const place = (r: Rule) => { try { return sourceLine(root, r) ?? null; } catch { return undefined; } }; // undefined: cannot tell
  const life = readLife(root);
  const was = new Set(life.srcGone);
  const gone = new Set<string>();
  const out: Change[] = [];
  let moved = false;
  for (const r of raw) {
    const l = place(r);
    if (l === undefined && was.has(r.id)) gone.add(r.id);
    else if (l === null) {
      gone.add(r.id);
      if (!was.has(r.id)) out.push({ id: r.id, text: r.text, from: "active", to: "expired", why: sourceGoneWhy(r) });
    } else if (l && (l.file !== r.source!.file || l.line !== r.source!.line)) moved = true;
  }
  if (moved)
    mutate(root, (all) => {
      for (const r of all) {
        const l = r.source && r.status === "active" ? place(r) : undefined;
        if (l) r.source = { ...r.source!, file: l.file, line: l.line };
      }
      return { rules: all, value: 0 };
    });
  if (out.length) updateStats(root, (st) => void out.forEach((c) => delete st[c.id])); // a line that comes back starts with no count
  if (out.length || gone.size !== was.size) writeLife(root, { ...life, srcGone: [...gone] });
  return out;
}

export function sweep(root: string, opts: SweepOpts = {}): { changes: Change[]; checked: number; notes: string[] } {
  const store = load(root);
  const retired = store.readOnly || opts.only ? [] : checkSources(root);
  const migrated = store.readOnly || opts.only ? [] : migrateScopeOnly(root, store.rules);
  const rules = store.readOnly ? [] : store.rules.filter((r) => (r.status === "active" || r.status === "stale") && (opts.only?.(r) ?? true));
  if (!rules.length) return { changes: retired, checked: 0, notes: migrated };
  const g = newG(root, opts.budgetMs);
  const life = readLife(root);
  const delta = new Map<string, { why: string; at: string } | undefined>(); // the stale flags this sweep sets or clears
  const c: Ctx = { root, g, git: hasGit(g), now: new Date(), life, moves: opts.moves ?? [], notes: [], sets: new Map(), squash: {} };
  const clean = (t: string) => scrub(t, contextFor(root)).text;
  const at = c.now.toISOString();
  const changes: Change[] = [...retired];
  const expired = new Map<string, { why: string; spec: string }>();
  const pending: { r: Rule; v: Verdict; why: string }[] = [];
  const spec = (r: Rule) => ({ expires: JSON.stringify(r.expires), anchors: JSON.stringify(r.anchors) });
  const evaluated = new Map(rules.map((r) => [r.id, spec(r)]));
  for (const r of rules) {
    const v = evaluate(r, c);
    if (v) pending.push({ r, v, why: clean(v.why) });
  }
  opts.beforeCommit?.();
  // A rule edited since it was evaluated gets no verdict on the old condition: the next sweep looks at the new one.
  const fresh = new Map(readStore(memoryPaths(root)).rules.map((r) => [r.id, r]));
  for (const { r, v, why } of pending) {
    if (v.status === "expired") {
      expired.set(r.id, { why, spec: evaluated.get(r.id)!.expires });
      continue;
    }
    if (JSON.stringify(fresh.get(r.id)?.anchors) !== evaluated.get(r.id)!.anchors) continue;
    delta.set(r.id, v.status === "stale" ? { why, at } : undefined);
    changes.push({ id: r.id, text: r.text, from: r.status, to: v.status, why });
  }
  if (expired.size) {
    // Applied under the lock; a rule someone else changed meanwhile is left alone.
    const done = mutate(root, (all) => {
      const done: string[] = [];
      for (const r of all) {
        const x = expired.get(r.id);
        if (!x || r.status !== "active" || JSON.stringify(r.expires) !== x.spec) continue;
        r.status = "expired";
        r.ended = { at, why: x.why };
        done.push(r.id);
      }
      return { rules: all, value: done };
    }).value;
    for (const id of done) {
      const r = rules.find((x) => x.id === id)!;
      delta.set(id, undefined);
      changes.push({ id, text: r.text, from: r.status, to: "expired", why: expired.get(id)!.why });
    }
  }
  if (!opts.only) life.squash = c.squash; // only what was used now: old tips drop out
  else Object.assign(life.squash, c.squash);
  try {
    // Written onto the file as it is now: a flag someone else changed meanwhile (update_rule status active) stays.
    const cur = readLife(root);
    const out: Life = { ...cur, tips: life.tips, bases: life.bases, squash: life.squash, stale: { ...cur.stale } };
    for (const [id, v] of delta) v ? (out.stale[id] = v) : delete out.stale[id];
    if (JSON.stringify(out) !== JSON.stringify(cur)) writeLife(root, out);
  } catch {
    /* the state is a nicety: the next sweep works it out again */
  }
  if (changes.length) audit(root, { event: "lifecycle", changes: changes.map((x) => ({ id: x.id, to: x.to, why: x.why })) });
  return { changes, checked: rules.length, notes: [...migrated, ...c.notes] };
}

const SWITCHES = /\bgit (checkout|switch|pull|merge|rebase|reset|restore|stash)\b/;
const MOVES = /\b(rm|mv|git (mv|rm|commit))\b/;

/**
 * For a Bash command that moves files or changes branches: the rules worth re-checking, and the moves it shows.
 * undefined = not such a command. A branch change or pull can touch anything, so it re-checks every rule. A commit
 * re-checks only branch rules: it is how the sweep sees a branch's work before the branch is merged and deleted.
 */
export function commandFilter(command: string, root: string): { only: (r: Rule) => boolean; moves: [string, string][] } | undefined {
  const switches = SWITCHES.test(command);
  if (!switches && !MOVES.test(command)) return undefined;
  const rel = (w: string) => relInside(root, w.replace(/^["']|["']$/g, "")) || undefined;
  const words = command.split(/[\s|<>&;()"'`=,]+/).map(rel).filter((t): t is string => !!t);
  const m = /\b(?:git )?mv\s+([^;&|\n]*)/.exec(command);
  const ops = (m?.[1] ?? "").split(/\s+/).filter((t) => t && !t.startsWith("-")).map(rel);
  const moves: [string, string][] = ops.length === 2 && ops[0] && ops[1] ? [[ops[0], ops[1]]] : [];
  const only = (r: Rule) => {
    if (switches) return true;
    if (/\bgit commit\b/.test(command) && r.expires?.type === "until-merged") return true;
    const points = [...(r.anchors ?? []).map((a) => a.split("#")[0]!), ...(r.expires?.type === "until-file-gone" ? [r.expires.path] : [])];
    return points.some((a) => words.some((w) => a === w || a.startsWith(w + "/") || w.startsWith(a + "/")));
  };
  return { only, moves };
}

const short = (t: string) => scrubClip(t, 90, projectRoot());

/** Rules that point at things that are gone: what Claude is told, so it can ask the user. At most 5 are shown. */
export function staleBlock(items: { id: string; text: string; why: string }[]): string {
  if (!items.length) return "";
  const lines = items.slice(0, 5).map((x) => `- ${short(x.text)} [${x.id}] (${x.why})`);
  if (items.length > 5) lines.push(`- ...and ${items.length - 5} more: see list_rules with status all.`);
  return `These rules point at things that no longer exist. Ask the user whether to update or forget them (update_rule with new paths, or status "active" to keep a rule as it is; or forget):\n${lines.join("\n")}`;
}

/** What a set of changes says to the user (systemMessage lines) and to Claude (context lines; the stale list is staleBlock's). */
export function report(changes: Change[]): { user: string[]; claude: string[] } {
  const user: string[] = [];
  const claude: string[] = [];
  for (const x of changes.filter((c) => c.to === "expired")) {
    user.push(`⌛ expired: ${short(x.text)} (${x.why})`);
    claude.push(`No longer applies, the restriction is lifted: ${short(x.text)} (${x.why})`);
  }
  const stale = changes.filter((c) => c.to === "stale");
  if (stale.length) {
    const shown = stale.slice(0, 3).map((x) => `${short(x.text)} (${x.why})`);
    if (stale.length > 3) shown.push(`and ${stale.length - 3} more`);
    user.push(`⚠ ${stale.length} rule${stale.length === 1 ? "" : "s"} may be stale: ${shown.join("; ")}`);
  }
  const back = changes.filter((c) => c.to === "active");
  if (back.length) user.push(`✓ active again: ${back.map((x) => short(x.text)).join("; ")}`);
  return { user, claude };
}
