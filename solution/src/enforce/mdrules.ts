// CLAUDE.md lines as virtual rules: they remind and enforce at action time, but are written to rules.json only when they escalate.
import { statSync } from "node:fs";
import { join } from "node:path";
import type { Rule } from "../store/schema.ts";
import { appliesHere, frontPaths, lineHash, readCache, scan, sourceGoneWhy, updateCache } from "../curate/claudemd.ts";
import { contextFor, scrub } from "../secrets/scrub.ts";
import { compare, prep } from "../curate/compare.ts";
import { CLAUSE, FORBID, forbiddenCommands, forbiddenPaths, inverted, templates } from "./match.ts";

// "go" and "make" are left out: they are everyday words, so only a backticked form counts for them.
const PROGRAMS = "npm yarn pnpm bun npx pip pip3 pipenv poetry uv conda jest vitest mocha pytest docker podman docker-compose make cargo go gradle mvn".split(" ").filter((w) => w !== "go" && w !== "make");
const KNOWN = new Set([...PROGRAMS, ..."git make go rm sudo kubectl terraform helm node python python3 ruby deno bash sh".split(" ")]);
/** A backticked span that looks like a command: a known program first, a ./ or / path, a bare script name (deploy.sh), or several words. Paths and code words are not. */
const isCommand = (t: string) => KNOWN.has(t.split(/\s/)[0]!) || /^\.{0,2}\//.test(t) || /\s/.test(t) || /^[\w-]+\.(?:sh|bash)$/.test(t);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A backticked form must end where a word ends: `npm i` is not npm init, `rm -rf /` is not rm -rf /tmp. */
const bound = (e: string) => (e.endsWith("/") ? e + "(?:[\\s`]|$)" : /\w$/.test(e) ? e + "(?:[^\\w-]|$)" : e);

const STOP = new Set("with for in on to when unless because and or but use we it this that the a an".split(" "));

/** Each known program a forbid clause names, with up to 3 plain words after it ("npm run build"): a bare program only when nothing follows. */
function programForms(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(FORBID)) {
    const clause = CLAUSE.exec(text.slice(m.index + m[0].length))![0];
    for (const w of PROGRAMS) {
      const at = new RegExp(`(?<![\\w-])${esc(w)}(?![\\w-])((?:\\s+[a-z][\\w:-]*)*)`).exec(clause);
      if (!at) continue;
      const rest: string[] = [];
      const plain = at[1]!.trim().split(/\s+/).filter(Boolean);
      for (const x of plain) if (!STOP.has(x) && rest.length < 3) rest.push(x); else break;
      // "npm install -g": a flag right after the words narrows the form to something we can't match: no rule
      if (rest.length === plain.length && /^\s+-/.test(clause.slice(at.index + at[0].length))) continue;
      out.add(`(?<![\\w-])${[w, ...rest].map(esc).join("\\s+")}(?:[^\\w-]|$)`);
    }
  }
  return [...out];
}

/** The programs a line says to use: the words after use/run/prefer/with/via that sit outside every forbid clause. */
export function recommended(text: string): string[] {
  let rest = text;
  for (const m of [...text.matchAll(FORBID)].reverse()) rest = rest.slice(0, m.index + m[0].length) + rest.slice(m.index + m[0].length + CLAUSE.exec(text.slice(m.index + m[0].length))![0].length);
  return [...rest.matchAll(/\b(?:use|run|prefer|with|via)\s+`?([\w.-]+)/gi)].map((m) => m[1]!);
}

/** What a line forbids: a template's form, or the generic reading of its forbid clauses. */
function forbidden(text: string): { commands: string[]; paths: string[]; vcs: boolean; tpl?: boolean } {
  const t = templates(text);
  if (t.length) {
    const paths = t.flatMap((x) => x.paths ?? []);
    return { commands: t.flatMap((x) => x.commands ?? []), paths, vcs: paths.length > 0, tpl: true };
  }
  const ticked = [...text.matchAll(/`([^`]+)`/g)].filter((m) => isCommand(m[1]!)).map((m) => bound(esc(m[1]!)));
  const candidates = [...programForms(text), ...ticked];
  const { paths, vcs } = forbiddenPaths(text); // an edit clause naming a path is a path rule, not a command
  const found = paths.length ? [] : forbiddenCommands(text, candidates, true);
  // a backticked form is the precise one: its bare program word ("npm" in `npm ci`) would ban more than the line says
  const commands = found.filter((c) => ticked.includes(c) || !found.some((t) => ticked.includes(t) && new RegExp(c).test(t)));
  // safety net: the bare program a line says to use is never banned, whatever the wording
  const use = recommended(text);
  return { commands: commands.filter((c) => !use.some((w) => c === `(?<![\\w-])${esc(w)}(?:[^\\w-]|$)` || c === bound(esc(w)))), paths, vcs };
}

function derive(root: string): Rule[] {
  const rules: Rule[] = [];
  const ctx = contextFor(root);
  for (const l of scan(root).lines) {
    if (!appliesHere(root, l.file) || scrub(l.file, ctx).text !== l.file) continue; // a secret in the file name: no rule from that file
    const text = l.part ?? l.text;
    const { commands, paths, vcs, tpl } = forbidden(text);
    if (!commands.length && !paths.length) continue;
    let when = new Date(0).toISOString();
    try {
      when = statSync(join(root, l.file)).mtime.toISOString();
    } catch {
      /* the file went away: the rule dies with the next scan */
    }
    const front = frontPaths(root, l.file);
    const only = front?.length ? front : undefined; // a rules file with `paths:` holds only inside them: they gate the rule (scope.within), the paths in its own line stay its scope
    rules.push({
      id: "md_" + lineHash(text).slice(0, 8), // from the words only: a move keeps the id and its count
      text,
      why: `written in ${l.file}:${l.line}`,
      who: "user",
      when,
      kind: "constraint",
      scope: { ...(commands.length ? { commands } : { paths }), ...(only ? { within: only } : {}) },
      // explicit where the generic reading of the text would not find the form again (a template) or Edit must stay free (commit/add)
      ...(commands.length && tpl ? { enforce: { mode: "remind" as const, match: { commands }, derived: true } } : !commands.length && vcs ? { enforce: { mode: "remind" as const, match: { paths, tools: [] }, derived: true } } : {}),
      source: { file: l.file, line: l.line, hash: lineHash(text) },
      status: "active",
    });
  }
  return rules;
}

/** The enforceable CLAUDE.md lines that no stored rule covers yet. Memoized in state/curate.json next to the scan. */
export function mdRules(root: string, rules: Rule[]): Rule[] {
  try {
    scan(root); // refreshes the cache and drops a stale md entry
    let md = readCache(root).md;
    if (!md) {
      md = derive(root);
      updateCache(root, (c) => {
        c.md = md;
      });
    }
    // an override whose line is gone (load() reads it as retired) hides nothing: the line that replaced it is read fresh
    const stored = rules.filter((r) => !(r.source && r.ended?.why === sourceGoneWhy(r))).map((r) => ({ id: r.id, status: r.status, p: prep(r.text) }));
    return md.filter((v) => {
      const p = prep(v.text);
      return !stored.some((r) => r.id === v.id || (r.status === "active" && compare(p, r.p) === "duplicate"));
    });
  } catch {
    return [];
  }
}
