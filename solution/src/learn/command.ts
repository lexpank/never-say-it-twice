// Reading a shell command: which program ran, which family of alternatives it belongs to, and a regex
// that a lesson about it can use. Plain string work, no real shell parsing.
import { basename } from "node:path";
import { patternProblem, WRAPPER_PREFIX } from "../enforce/saferegex.ts";

// Programs that are alternatives to each other: a failure of one pairs with a success of another.
const FAMILIES: Record<string, string[]> = {
  js: ["npm", "pnpm", "yarn", "bun", "npx", "node", "tsx", "vitest", "jest"],
  py: ["python", "python3", "pip", "pytest", "uv", "poetry", "pipenv"],
  make: ["make", "just", "task"],
  rust: ["cargo"],
  go: ["go"],
  docker: ["docker", "docker-compose", "podman"],
  jvm: ["gradle", "gradlew", "mvn", "mvnw"],
  ruby: ["bundle", "rake", "rails", "rspec"],
  php: ["php", "composer", "artisan"],
  dotnet: ["dotnet"],
};
const FAMILY = new Map(Object.entries(FAMILIES).flatMap(([f, ps]) => ps.map((p) => [p, f] as const)));
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
/** Commands whose failure teaches nothing: they inspect, and grep exits 1 for "no match". */
export const INSPECTION = new Set(["ls", "cat", "which", "test", "[", "grep"]);

export type Parsed = {
  /** The program and its subcommand words: "npm run test:unit", "python -m pytest", "make". */
  program: string;
  /** The bare program name, for typo checks. */
  base: string;
  family: string;
  /** Matches this command at its start in later Bash calls. Missing when a chain left it unclear which part failed. */
  regex?: string;
  /** For `npm|pnpm|yarn run X`: X. */
  script?: string;
  /** The output goes through tail/head/grep and the like, so the exit code is not this command's. */
  filtered: boolean;
};

/** "npm install", "git push": the program and its subcommand word, nothing that can hold a value. */
export function commandFamily(command: string): string {
  const [prog = "", sub = ""] = squash(command).split(" ");
  return [prog.split("/").pop(), /^[a-z][a-z0-9:-]*$/i.test(sub) ? sub : ""].filter(Boolean).join(" ").slice(0, 60);
}

export const squash = (command: string) => command.trim().replace(/\s+/g, " ");

// Words with their quotes kept together, and the operators between commands.
const TOKEN = /&&|\|\||[;|\n]|(?:[^\s'"&|;]|&(?!&)|'[^']*'|"[^"]*")+/g;
const FILTERS = new Set(["tail", "head", "grep", "less", "more", "wc", "sort", "uniq", "cut", "tee", "awk", "sed", "cat"]);
const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");

/** Commands (split at && || ; newline), each a list of pipe stages, each a list of words. */
function chain(command: string): string[][][] {
  const out: string[][][] = [[[]]];
  for (const t of command.match(TOKEN) ?? []) {
    if (t === "&&" || t === "||" || t === ";" || t === "\n") out.push([[]]);
    else if (t === "|") out.at(-1)!.push([]);
    else out.at(-1)!.at(-1)!.push(t);
  }
  return out.filter((c) => c[0]!.length);
}

/**
 * shortcut: no real shell parsing (no subshells, no `sudo` flags beyond -u/-g); a regex is only made for
 * a command that is alone or whose program the error names. Upgrade if real commands defeat it.
 */
export function parseCommand(command: string, error = ""): Parsed | undefined {
  const found = chain(command).flatMap((stages) => {
    const t = [...stages[0]!];
    const lead: string[] = [];
    for (;;) {
      const w = t[0];
      if (w === undefined) return [];
      if (/^[A-Za-z_]\w*=/.test(w) || w === "time" || w === "env") t.shift();
      else if (w === "sudo") {
        t.shift();
        while (t[0]?.startsWith("-")) t.splice(0, /^-[ug]$/.test(t[0]) ? 2 : 1);
      } else if (w === "npx" || w === "bunx") lead.push(t.shift()!);
      else if ((w === "pnpm" || w === "yarn") && (t[1] === "exec" || t[1] === "dlx")) lead.push(...t.splice(0, 2));
      else break;
    }
    if (/^(?:cd|pushd|popd)$/.test(t[0]!)) return []; // moving around is not the command that failed
    const base = basename(t[0]!);
    const words = [base];
    // A bare word after the program is its subcommand (npm test, cargo test, make build); a path or flag is not.
    if (t[1] === "-m" && t[2]) words.push("-m", t[2]);
    else if (t[1] && /^[a-z][\w:-]*$/.test(t[1])) {
      words.push(t[1]);
      if (t[1] === "run" && t[2] && /^[\w:.-]+$/.test(t[2])) words.push(t[2]);
    }
    const last = stages.length > 1 ? basename(stages.at(-1)![0] ?? "") : "";
    return [{ lead, words, base, filtered: FILTERS.has(last) }];
  });
  const named = (f: { words: string[] }) => new RegExp(`(?:^|[^\\w-])${f.words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}(?![\\w-])`, "i").test(error);
  const x = found.length === 1 ? found[0] : found.find(named);
  const pick = x ?? found.at(-1);
  if (!pick) return undefined;
  const program = pick.words.join(" ");
  const prefix = WRAPPER_PREFIX;
  const built = prefix + [...pick.lead, ...pick.words].map(esc).join("\\s+") + "(?:\\s|$)";
  const regex = x && !patternProblem(built) ? built : undefined; // a pattern the store would refuse is never suggested
  const script = PACKAGE_MANAGERS.has(pick.base) && pick.words[1] === "run" ? pick.words[2] : undefined;
  return { program, base: pick.base, family: FAMILY.get(pick.base) ?? pick.base, filtered: pick.filtered, ...(regex ? { regex } : {}), ...(script ? { script } : {}) };
}

/**
 * The regex matches the command that worked too: keep it only if the next word of the working command can
 * be excluded (`make` vs `make -C sub`); when the difference is elsewhere (an env var, a `cd`), there is no regex.
 */
export function distinguish(regex: string, working: string): string | undefined {
  const m = new RegExp(regex).exec(working);
  if (!m) return regex;
  const next = (working.slice(m.index + m[0].length).match(TOKEN) ?? [])[0];
  if (!next || /^(?:&&|\|\||[;|\n])$/.test(next)) return undefined;
  // no lookahead (it cannot run in linear time): "end, or a word other than `next`", spelled out letter by letter
  const ch = (c: string) => (/\w/.test(c) ? c : `\\${c}`);
  const alts = [`[^\\s${ch(next[0]!)}]\\S*`];
  for (let k = 1; k <= next.length; k++) alts.push([...next.slice(0, k)].map(ch).join("") + (k < next.length ? `(?:[^\\s${ch(next[k]!)}]\\S*|\\s|$)` : "\\S+"));
  const out = `${regex}(?:$|\\s*(?:${alts.join("|")}))`;
  return next.length > 12 || patternProblem(out) || new RegExp(out).test(working) ? undefined : out;
}

/** Commands that only look at things: their failure teaches nothing, and their success is no way round a failure. */
export const isLookup = (p: Parsed, command: string) => INSPECTION.has(p.base) || /(?:^|\s)(?:-v|-V|--version|-h|--help)(?:\s|$)/.test(command);

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** `gti` then `git`: a slip of the fingers, not a lesson. Two known tools (npm, pnpm) are different programs, not a typo. */
export const isTypo = (failed: string, worked: string) =>
  failed !== worked && distance(failed, worked) <= 2 && !(FAMILY.has(failed) && FAMILY.has(worked));

/** Network and rate-limit errors come and go: not project knowledge. */
export const isTransient = (error: string) => /ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up|\b5\d\d\s|rate limit|429/i.test(error);

/** Errors that say how the command is to be run (not found, missing script, unset variable...): what a lesson is for. */
export const isHowTo = (text: string) =>
  /command not found|not recognized as|Missing script|No module named|no test specified|not set\b|is undefined|unbound variable|unknown (?:command|option|flag)|unrecognized (?:command|option|arguments?)|No rule to make target|No targets specified|no makefile|ENOENT|\busage:|missing (?:required )?(?:argument|option|parameter|flag|--\w)|requires? an? (?:argument|value)|(?:pass|use|try) --\w/i.test(text);
