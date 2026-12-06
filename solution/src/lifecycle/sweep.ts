// The lifecycle sweep: which rules have ended (expiry condition met) or gone stale (an anchor is gone), and
// which stale ones are fine again. Git or file trouble means "unknown": the rule is left as it is.
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { load, mutate, atomicWrite } from "../store/store.ts";
import { memoryPaths } from "../store/paths.ts";
import type { Rule, Status } from "../store/schema.ts";
import { matchesGlob, normPath } from "../recall/glob.ts";
import { audit } from "../util/log.ts";
import { anchorMissing } from "./anchors.ts";
import { defaultBranch, hasGit, headSha, isMerged, lsFiles, newG, renamedTo, renames, type G } from "./git.ts";

export type Change = { id: string; text: string; from: Status; to: "active" | "expired" | "stale"; why: string };
type Verdict = { status: "active" | "expired" | "stale"; why: string };

type Ctx = {
  root: string;
  g: G;
  git: boolean;
  now: Date;
  def?: string | undefined;
  defDone?: boolean;
  files?: string[] | undefined;
  filesDone?: boolean;
  ren?: [string, string][];
  merged: Map<string, ReturnType<typeof isMerged>>;
};

const hasWild = (p: string) => /[*?{[]/.test(p);

function filesOf(c: Ctx): string[] | undefined {
  if (!c.filesDone) {
    c.filesDone = true;
    c.files = c.git ? lsFiles(c.g) : undefined;
  }
  return c.files;
}

/** "unknown" when it can't be told (no git, timeout). */
function fileGone(c: Ctx, path: string): boolean | "unknown" {
  if (!hasWild(path)) return !existsSync(join(c.root, path));
  const files = filesOf(c);
  return files ? !files.some((f) => matchesGlob(f, path)) : "unknown";
}

/** The expiry condition: a verdict when it ended or can't be resolved, "ok" when it still holds, "unknown" when it can't be told. */
function checkExpiry(r: Rule, c: Ctx): Verdict | "ok" | "unknown" {
  const e = r.expires;
  if (!e || e.type === "manual") return "ok";
  if (e.type === "date") return Date.parse(e.at) < c.now.getTime() ? { status: "expired", why: `${e.at.slice(0, 10)} has passed` } : "ok";
  if (e.type === "until-file-gone") {
    const gone = fileGone(c, e.path);
    return gone === "unknown" ? "unknown" : gone ? { status: "expired", why: `${e.path} is gone` } : "ok";
  }
  if (!c.git) return "unknown";
  if (!c.defDone) {
    c.defDone = true;
    c.def = defaultBranch(c.g);
  }
  if (!c.merged.has(e.branch)) c.merged.set(e.branch, isMerged(c.g, e.branch, c.def));
  switch (c.merged.get(e.branch)) {
    case "merged":
      return { status: "expired", why: `${e.branch} merged into ${c.def}` };
    case "missing":
      return { status: "stale", why: `can't find branch ${e.branch}` };
    case "not-merged":
      return "ok";
    default:
      return "unknown";
  }
}

function checkAnchors(r: Rule, c: Ctx): Verdict | "ok" | "unknown" {
  const gone: string[] = [];
  let unknown = false;
  for (const a of r.anchors ?? []) {
    const m = anchorMissing(c.root, a);
    if (m === undefined) unknown = true;
    else if (m) {
      const path = a.split("#")[0]!;
      const to = a === path && c.git ? renamedTo((c.ren ??= renames(c.g)), path) : undefined;
      gone.push(`${a} is gone${to ? `; git shows it renamed to ${to}` : ""}`);
    }
  }
  if (gone.length) return { status: "stale", why: gone.join("; ").slice(0, 300) };
  return unknown ? "unknown" : "ok";
}

/** What should change for this active or stale rule? null = nothing. */
function evaluate(r: Rule, c: Ctx): Verdict | null {
  const e = checkExpiry(r, c);
  const ended = typeof e === "object" && e.status === "expired";
  const a = ended ? "ok" : checkAnchors(r, c);
  const v = ended ? e : typeof a === "object" ? a : typeof e === "object" ? e : null;
  if (v) return v.status === r.status ? null : v;
  // Nothing is wrong any more: a rule the plugin marked stale comes back; one that could not be checked stays.
  return r.status === "stale" && e === "ok" && a === "ok" ? { status: "active", why: "its anchors are back" } : null;
}

const CACHE_MS = 10 * 60_000;

/** Key of the last full sweep: HEAD, the rules file's mtime, and a 10-minute bucket. */
function cacheKey(c: Ctx, rulesFile: string): string {
  let mtime = 0;
  try {
    mtime = statSync(rulesFile).mtimeMs;
  } catch {
    /* no file */
  }
  return `${c.git ? (headSha(c.g) ?? "?") : "-"}|${mtime}|${Math.floor(c.now.getTime() / CACHE_MS)}`;
}

export type SweepOpts = {
  /** Only these rules (a targeted sweep); such a sweep ignores the cache. */
  only?: (r: Rule) => boolean;
  /** A full sweep that ignores the cache (check_rules). */
  force?: boolean;
  budgetMs?: number;
};

export function sweep(root: string, opts: SweepOpts = {}): { changes: Change[]; checked: number } {
  const store = load(root);
  if (store.readOnly) return { changes: [], checked: 0 };
  const rules = store.rules.filter((r) => (r.status === "active" || r.status === "stale") && (opts.only?.(r) ?? true));
  if (!rules.length) return { changes: [], checked: 0 };
  const p = memoryPaths(root);
  const g = newG(root, opts.budgetMs);
  const c: Ctx = { root, g, git: hasGit(g), now: new Date(), merged: new Map() };
  const useCache = !opts.only && !opts.force;
  const cachePath = join(p.state, "sweep.json");
  if (useCache) {
    try {
      if ((JSON.parse(readFileSync(cachePath, "utf8")) as { key?: string }).key === cacheKey(c, p.rules)) return { changes: [], checked: 0 };
    } catch {
      /* no cache yet */
    }
  }
  const verdicts = new Map<string, Verdict>();
  for (const r of rules) {
    const v = evaluate(r, c);
    if (v) verdicts.set(r.id, v);
  }
  let changes: Change[] = [];
  if (verdicts.size) {
    const at = c.now.toISOString();
    // Applied under the lock; a rule someone else changed meanwhile is left alone.
    changes = mutate(root, (all) => {
      const done: Change[] = [];
      for (const r of all) {
        const v = verdicts.get(r.id);
        if (!v || (r.status !== "active" && r.status !== "stale")) continue;
        if (!rules.some((x) => x.id === r.id && x.status === r.status)) continue;
        done.push({ id: r.id, text: r.text, from: r.status, to: v.status, why: v.why });
        r.status = v.status;
        if (v.status === "active") delete r.ended;
        else r.ended = { at, why: v.why };
      }
      return { rules: all, value: done };
    }).value;
    audit(root, { event: "lifecycle", changes: changes.map((x) => ({ id: x.id, to: x.to, why: x.why })) });
  }
  if (useCache) {
    try {
      mkdirSync(p.state, { recursive: true });
      atomicWrite(cachePath, JSON.stringify({ key: cacheKey(c, p.rules), at: c.now.toISOString() }) + "\n");
    } catch {
      /* a cache is a nicety */
    }
  }
  return { changes, checked: rules.length };
}

const MOVES = /\b(rm|mv|git (mv|rm|merge|pull|checkout|switch|rebase))\b/;
const MERGES = /\bgit (merge|pull)\b/;

/** For a Bash command that moves files or changes branches: the rules worth re-checking. undefined = not such a command. */
export function commandFilter(command: string): ((r: Rule) => boolean) | undefined {
  if (!MOVES.test(command)) return undefined;
  const words = command.split(/[\s|<>&;()"'`=,]+/).map((t) => normPath(t).replace(/\/+$/, "")).filter((t) => t && t !== ".");
  const merges = MERGES.test(command);
  return (r) => {
    if (merges && r.expires?.type === "until-merged") return true;
    const points = [...(r.anchors ?? []).map((a) => a.split("#")[0]!), ...(r.expires?.type === "until-file-gone" ? [r.expires.path] : [])];
    return points.some((a) => words.some((w) => a === w || a.startsWith(w + "/") || w.startsWith(a + "/")));
  };
}

const short = (t: string) => (t.length > 90 ? t.slice(0, 87) + "..." : t);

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
  if (stale.length) user.push(`⚠ ${stale.length} rule${stale.length === 1 ? "" : "s"} may be stale: ${stale.map((x) => `${short(x.text)} (${x.why})`).join("; ")}`);
  const back = changes.filter((c) => c.to === "active");
  if (back.length) user.push(`✓ active again: ${back.map((x) => short(x.text)).join("; ")}`);
  return { user, claude };
}
