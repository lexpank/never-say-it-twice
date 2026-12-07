// What counts as breaking a rule: the forbidden action, derived from the rule or set explicitly (enforce.match).
// When unsure it says "not forbidden": a false deny is worse than a missed break.
import type { Rule } from "../store/schema.ts";
import { normPath, tokenMatchesAny } from "../recall/glob.ts";
import { relativeTo } from "../store/paths.ts";
import { posix } from "node:path";
import { EDIT_TOOLS, isEnforceable } from "./actions.ts";
import { MAX_SUBJECT, safeRegex } from "./saferegex.ts";
import { once } from "../util/memo.ts";

/** root: the project folder, to turn absolute paths in a command into project paths. cwd: the folder the command runs in, project-relative (undefined: the project folder). */
export type Action = { tool: string; path?: string; command?: string; root?: string; cwd?: string };
type Match = NonNullable<NonNullable<Rule["enforce"]>["match"]>;

export const FORBID = /\b(?:not(?!\s+(?:every|all|always|only|just|necessarily|each)\b)|never|avoid|instead of|stop using|don'?t|do not)\b/gi;

/** A forbid clause runs to the next , ; dash, ": ", "(" or sentence end: a "." inside a name (deploy.sh) or a backtick span does not end it. */
export const CLAUSE = /^(?:`[^`]*`|(?! [-–—] |[—–]|: |\()[^.;,\n`]|\.(?=\S))*/;

/** A pattern outside the safe subset (or invalid) never matches. */
const regex = (p: string) => safeRegex(p) ?? /(?!)/;

/** A clause that says what to do, not what to avoid: "forget to run X", "push without running X", "outside src/". */
export const inverted = (clause: string) => /^\s*(?:ever\s+)?(?:forget|skip|miss|omit)\b/i.test(clause) || /\b(?:without|outside|other than|unless|except)\b/i.test(clause);

/** Commands the rule text forbids: named after a forbid word (up to the next , ; .) and nowhere else in the text, so the allowed form is never the trigger. */
/** trusted: the plugin built the patterns itself (escaped literals), so one over the length limit still reads the text; it is switched off later and list_rules says so. */
export function forbiddenCommands(text: string, commands: string[], trusted = false): string[] {
  return commands.filter((p) => {
    const re = trusted ? new RegExp(p) : regex(p);
    return [...text.matchAll(FORBID)].some((m) => {
      const from = m.index + m[0].length;
      const clause = CLAUSE.exec(text.slice(from))![0];
      return !inverted(clause) && re.test(clause.trim()) && !re.test(text.slice(0, from) + text.slice(from + clause.length));
    });
  });
}

/** Folders and files an "edit/commit/…" clause after a forbid word names. vcs: only commit/add verbs, so the Edit tools may still touch them. */
export function forbiddenPaths(text: string): { paths: string[]; vcs: boolean } {
  const out: string[] = [];
  let vcs = true;
  for (const m of text.matchAll(FORBID)) {
    const clause = CLAUSE.exec(text.slice(m.index + m[0].length))![0];
    if (inverted(clause)) continue;
    // the verb must reach the path through at most 3 filler words: "write tests in src/" is about tests, not src/
    const verb = /\b(edit|touch|modify|change|write|delete|remove|add|commit(?: to)?)\s+(?:(?:the|any|anything|files?|in|inside|under|within|to|of|this|that)\s+){0,3}(?=`[^`\s]+`|[\w@.~-]+\/|[\w-]+\.[a-z0-9]{1,5}\b)/i.exec(clause);
    if (!verb) continue;
    if (!/^(?:add|commit)/i.test(verb[1]!)) vcs = false;
    const named = clause.slice(verb.index + verb[0].length);
    for (const tm of named.matchAll(/`[^`\s]+`|[\w@.~-]+\/[\w@.~\-/*]*|[\w-]+\.[a-z0-9]{1,5}\b/g)) {
      const rest = named.slice(tm.index + tm[0].length);
      if (/^\s*(?:that|which|with|using)\b/i.test(rest) || (/\b(?:manually|by hand)\b/i.test(rest) && !/^\s*(?:manually|by hand)\b/i.test(rest))) continue; // a qualified action ("src/ that uses eval", "package.json versions manually") is not the whole path
      const p = tm[0].replace(/`/g, "");
      if (!p.includes("/") && !/\.\w{1,5}$/.test(p)) continue;
      if (/[*?{]/.test(p)) out.push(p);
      else if (p.endsWith("/")) out.push(p.slice(0, -1), p + "**");
      else if (!/\.\w{1,5}$/.test(p)) out.push(p, p + "/**");
      else out.push(p);
    }
  }
  return { paths: out, vcs: vcs && out.length > 0 };
}

/** Well-known rules with an exact form, tried before the generic reading. A plain `git push` on main can't be told from the command alone: left out. */
const FORCE = String.raw`\b(?:never|don'?t|do not|no)\b.{0,20}\bforce[- ]?push`;
// the force flag and the branch, in either order, as one pattern without lookahead: each is checked by the one before it (lookbehind), so "--force main" shares its space
const FLAG = String.raw`(?<=\s)(?:-f|--force|--force-with-lease)(?:[^\w-]|$)`;
const BRANCH = String.raw`(?<=\s)(?:\S*:)?(?:main|master)(?:\s|$)`;
const FORCE_MAIN = [`git\\s+push\\b.*${FLAG}.*${BRANCH}`, `git\\s+push\\b.*${BRANCH}.*${FLAG}`];
const TEMPLATES: { test: RegExp; commands?: string[]; paths?: string[] }[] = [
  { test: /\b(?:never|don'?t|do not)\b.{0,30}(?<!\bforce[- ]?)\bpush\b.{0,30}\b(?:to|into|on)\s+(?:main|master)\b/i, commands: ["git\\s+push(?:\\s+\\S+)*\\s+(?:origin\\s+)?(?:main|master)(?:\\s|$)", "git\\s+push(?:\\s+\\S+)*\\s+\\S*:(?:main|master)(?:\\s|$)"] },
  // force push to main: one form needing both; no main named: any force push, unless a qualifier ("shared", "protected") says which branches
  { test: new RegExp(`${FORCE}.{0,30}\\b(?:main|master)\\b`, "i"), commands: FORCE_MAIN },
  { test: new RegExp(`^(?!.*\\b(?:main|master|shared|protected|others?)\\b).*${FORCE}`, "i"), commands: ["git\\s+push\\b.*\\s(?:-f|--force|--force-with-lease)(?:[^\\w-]|$)"] },
  { test: /\b(?:never|don'?t|do not|no)\s+(?:use\s+|run\s+)?sudo\b(?!\s+(?:needed|required|for|with))/i, commands: ["(?<![\\w-])sudo(?:[^\\w-]|$)"] },
  { test: /\b(?:never|don'?t|do not)\b.{0,20}\bcommit\b.{0,20}\.env\b/i, paths: [".env", ".env.{local,production,development,test,staging,prod,dev}", ".env.*.local"] },
];

/** The templates a line matches, unless the clause after the match makes it a condition ("push to main without a review"). */
export const templates = (text: string) =>
  TEMPLATES.filter((x) => {
    const m = x.test.exec(text);
    return m && !inverted(CLAUSE.exec(text.slice(m.index + m[0].length))![0]);
  });

/** The forbidden action of a rule, or nothing when the rule is not enforceable (preferences, "always do X", an unclear forbidden form). */
export const matchOf = (r: Rule): Match | undefined => once(r, () => deriveMatch(r)); // a rule does not change during one hook run
function deriveMatch(r: Rule): Match | undefined {
  const e = r.enforce?.match;
  if (e) {
    if (e.tools?.length && !e.tools.some(isEnforceable)) return undefined; // a hand-edited Grep rule enforces nothing
    const tools = e.tools?.filter(isEnforceable) ?? (e.paths ? EDIT_TOOLS : undefined);
    return { ...e, ...(tools ? { tools } : {}) };
  }
  const s = r.scope; // the scope only says where to show the rule: a forbidden action comes from enforce.match or a negative clause
  const t = r.kind === "constraint" ? templates(r.text) : [];
  const f = r.kind === "constraint" ? (t.length ? { paths: t.flatMap((x) => x.paths ?? []), vcs: true } : forbiddenPaths(r.text)) : undefined;
  if (f?.paths.length) return { tools: f.vcs ? [] : EDIT_TOOLS, paths: f.paths };
  if (t.some((x) => x.commands)) return { commands: t.flatMap((x) => x.commands ?? []) };
  const commands = r.kind === "lesson" ? s.commands : s.commands && forbiddenCommands(r.text, s.commands);
  return commands?.length ? { commands } : undefined;
}

type Word = { s: string; q: boolean };
/** One simple command: its words and the files it redirects output to. */
type Seg = { words: Word[]; writes: string[] };

// shortcut: a small shell reader (quotes, comments, heredocs, redirects, && ; | $( ) ); no variables, aliases, `cd`, `sh -c "…"` or scripts, which are missed. Upgrade if a real parser is needed.
const parsed = new Map<string, Seg[]>();
/** A command is parsed once however many rules look at it (the last few are kept). */
function segments(cmd: string): Seg[] {
  let s = parsed.get(cmd);
  if (!s) {
    s = parse(cmd);
    if (parsed.size >= 8) parsed.delete(parsed.keys().next().value!);
    parsed.set(cmd, s);
  }
  return s;
}
function parse(cmd: string): Seg[] {
  const segs: Seg[] = [];
  let words: Word[] = [];
  let writes: string[] = [];
  let cur = "";
  let has = false;
  let quoted = false;
  let next: "write" | "drop" | "delim" | undefined;
  const heredocs: string[] = [];
  const word = () => {
    if (!has) return;
    const w = { s: cur, q: quoted };
    cur = "";
    has = quoted = false;
    if (next === "write") {
      if (!w.s.startsWith("&")) writes.push(w.s);
    } else if (next === "delim") heredocs.push(w.s);
    else if (!next) words.push(w);
    next = undefined;
  };
  const seg = () => {
    word();
    next = undefined;
    if (words.length || writes.length) segs.push({ words, writes });
    words = [];
    writes = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (c === "\\") {
      if (cmd[i + 1] !== "\n") {
        cur += cmd[i + 1] ?? "";
        has = true;
      }
      i++;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < cmd.length && cmd[j] !== c) j += c === '"' && cmd[j] === "\\" ? 2 : 1;
      cur += cmd.slice(i + 1, j);
      has = quoted = true;
      i = j;
    } else if (c === "\n") {
      seg();
      for (const d of heredocs.splice(0)) {
        for (;;) {
          const e = cmd.indexOf("\n", i + 1);
          const line = cmd.slice(i + 1, e < 0 ? cmd.length : e);
          i = e < 0 ? cmd.length : e;
          if (e < 0 || line.trim() === d) break;
        }
      }
    } else if (/\s/.test(c)) word();
    else if (c === "#" && !has) {
      while (i + 1 < cmd.length && cmd[i + 1] !== "\n") i++;
    } else if (c === ";" || c === "(" || c === ")" || c === "`") seg();
    else if (c === "&" && cmd[i + 1] !== ">") {
      if (cmd[i + 1] === "&") i++;
      seg();
    } else if (c === "|") {
      if (cmd[i + 1] === "|") i++;
      seg();
    } else if (c === "$" && cmd[i + 1] === "(") {
      seg();
      i++;
    } else if (c === ">" || c === "<" || c === "&") {
      if (has && !quoted && /^\d+$/.test(cur)) has = false; // 2>file: the 2 is a file descriptor
      word();
      if (c === "<" && cmd[i + 1] === "<") {
        const here = cmd[i + 2] !== "<";
        i += here ? 1 : 2;
        if (here && cmd[i + 1] === "-") i++;
        next = here ? "delim" : "drop";
      } else if (c === "<") next = "drop";
      else {
        while (cmd[i + 1] === ">" || cmd[i + 1] === "|") i++;
        if (cmd[i + 1] === "&") i++; // 2>&1: no file
        else next = "write";
      }
    } else {
      cur += c;
      has = true;
    }
  }
  seg();
  return segs;
}

// Words that run another command: "sudo npm i", "FOO=1 npm i", "npx prisma migrate".
const WRAPPER = /^(?:\w+=.*|env|sudo|time|nohup|exec|command|npx|bunx|pnpx|xargs|nice|then|do|else|!|bash|sh|zsh|node|python3?|ruby|perl|deno|bun)$/;

/** Where the command itself starts, after wrappers and their flags. */
function commandStarts(words: Word[]): number[] {
  const out = [0];
  for (let i = 0; i < words.length && !words[i]!.q && (WRAPPER.test(words[i]!.s) || words[i]!.s.startsWith("-")); i++) out.push(i + 1);
  return out;
}

const text = (words: Word[]) => words.map((w) => (w.q ? '""' : w.s)).join(" ");

/** Files a simple command writes, deletes or moves away: redirects, rm/mv/cp/tee/truncate/sed -i/git checkout --/git add/git commit. */
function writeTargets(seg: Seg, vcs: boolean): string[] {
  const i = commandStarts(seg.words).at(-1)!;
  const name = seg.words[i]?.s.replace(/^.*\//, "");
  const args = seg.words.slice(i + 1).map((w) => w.s);
  // the value of -m/-F is a message or a file to read, not a file written
  const files = args.filter((a, k) => !a.startsWith("-") && !(args[0] === "commit" && /^(?:-\w*[mF]|--message|--file)$/.test(args[k - 1] ?? "")));
  const sub = files[0];
  let out: string[] = [];
  if (name && /^(rm|rmdir|truncate|shred|tee|mv)$/.test(name)) out = files;
  else if (name === "cp") out = files.slice(-1);
  else if ((name === "sed" || name === "perl") && args.some((a) => /^-\w*i|^--in-place/.test(a))) out = files;
  else if (name === "git" && sub === "checkout") out = args.includes("--") ? args.slice(args.indexOf("--") + 1) : [];
  else if (name === "git" && (sub === "add" || sub === "commit")) out = vcs ? files.slice(1) : []; // only a commit/add rule (tools: []) is about these
  else if (name === "git" && (sub === "restore" || sub === "rm" || sub === "clean")) out = files.slice(1);
  return [...out, ...seg.writes];
}

/** Every file a command writes, deletes or moves away, as written. */
export const commandWrites = (command: string): string[] => segments(command).flatMap((s) => writeTargets(s, false));

/** A command's path as a project path; undefined when it is outside the project. */
function projectPath(t: string, root?: string): string | undefined {
  const p = t.replace(/^\$\{?(?:PWD|CLAUDE_PROJECT_DIR)\}?\//, "");
  return p.startsWith("/") ? (root ? relativeTo(root, p) : undefined) : normPath(p);
}

/** Does the simple command (after any wrapper words) start with something this pattern matches? */
const starts = (re: RegExp, s: Seg): boolean => commandStarts(s.words).some((i) => { const w = s.words.slice(i); const bare = w[0] && !w[0].q ? [{ ...w[0], s: w[0].s.replace(/^.*\//, "") }, ...w.slice(1)] : w; return [w, bare].some((x) => re.exec(text(x).slice(0, MAX_SUBJECT))?.index === 0); });

/** A command with a simple command too long to check against patterns: a block rule cannot vouch for it (S20.1). Quoted text counts as nothing, a heredoc body is skipped. */
export const unchecked = (command: string): boolean => segments(command).some((s) => text(s.words).length > MAX_SUBJECT);

/**
 * A rule from a `.claude/rules` file with `paths:` (scope.within) holds only for actions inside those paths: the file edited, or for a command
 * the words of a segment that has the rule's forbidden form, the folder it runs in (the hook's cwd, moved by an earlier `cd`/`pushd`) and where it writes.
 * shortcut: a `cd` inside ( ) or a subshell still counts for the rest of the command, and `cd $VAR`, `cd -` and a bare `cd` are ignored; upgrade if a rule needs the exact folder.
 */
export function inWithin(r: Rule, a: Action): boolean {
  const within = r.scope.within;
  if (!within?.length) return true;
  if (a.tool !== "Bash") return !!a.path && tokenMatchesAny(normPath(a.path), within);
  const forms = (matchOf(r)?.commands ?? r.scope.commands)?.map(regex);
  let cwd = a.cwd ?? "";
  const at = (t: string) => (/^(?:\/|\$\{?(?:PWD|CLAUDE_PROJECT_DIR)\}?\/)/.test(t) ? projectPath(t, a.root) : posix.normalize(posix.join(cwd, normPath(t))).replace(/^\.$/, ""));
  return segments(a.command ?? "").some((s) => {
    const dir = s.words[0] && !s.words[0].q && /^(?:cd|pushd)$/.test(s.words[0].s) ? s.words[1]?.s : undefined;
    if (dir && !/^[-~$]/.test(dir)) cwd = at(dir) ?? "../outside";
    if (forms?.length && !forms.some((re) => starts(re, s))) return false;
    return [cwd, ...[...s.words.map((w) => w.s), ...s.writes].map(at)].some((p) => !!p && tokenMatchesAny(p, within));
  });
}

/** Is this action the forbidden one? */
export function hits(r: Rule, a: Action): boolean {
  const m = matchOf(r);
  if (!m || !inWithin(r, a)) return false;
  if (a.tool === "Bash") {
    const segs = segments(a.command ?? "");
    if (m.commands?.some((p) => { const re = regex(p); return segs.some((s) => starts(re, s)); })) return true;
    // a rule that names only the Read tool is about reading: a Bash write is not it
    const writes = !m.tools?.length || m.tools.some((t) => t === "Bash" || (EDIT_TOOLS as string[]).includes(t));
    return !!m.paths && writes && segs.some((s) => writeTargets(s, m.tools?.length === 0).some((t) => { const p = projectPath(t, a.root); return !!p && tokenMatchesAny(p, m.paths); }));
  }
  if (!m.tools && !m.paths) return false;
  if (m.tools && !m.tools.some((t) => t.toLowerCase() === a.tool.toLowerCase())) return false;
  return m.paths ? !!a.path && tokenMatchesAny(normPath(a.path), m.paths) : true;
}
