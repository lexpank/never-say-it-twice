// Reading a shell command: which program ran, which family of alternatives it belongs to, and a regex
// that a lesson about it can use. Plain string work, no real shell parsing.
import { basename } from "node:path";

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
const WRAPPERS = new Set(["sudo", "time", "env", "npx", "bunx"]);
/** Commands whose failure teaches nothing: they inspect, and grep exits 1 for "no match". */
export const INSPECTION = new Set(["ls", "cat", "which", "test", "[", "grep"]);

export type Parsed = {
  /** The program, plus the subcommand for package managers: "npm test", "npm run". */
  program: string;
  /** The bare program name, for typo checks. */
  base: string;
  family: string;
  /** Matches this command in later Bash calls. */
  regex: string;
};

export const squash = (command: string) => command.trim().replace(/\s+/g, " ");

/**
 * shortcut: only the last `a && b` / `a; b` segment (before any pipe) is read, and quoting is not parsed;
 * `sudo -u x` style flags are not skipped. Upgrade if real commands defeat it.
 */
export function parseCommand(command: string): Parsed | undefined {
  const segment = command.split(/&&|\|\||;|\n/).map((s) => s.trim()).filter(Boolean).pop() ?? "";
  const t = segment.split("|")[0]!.trim().split(/\s+/).filter(Boolean);
  for (;;) {
    const w = t[0];
    if (w === undefined) return undefined;
    if (/^[A-Za-z_]\w*=/.test(w) || WRAPPERS.has(w)) t.shift();
    else if ((w === "pnpm" || w === "yarn") && (t[1] === "exec" || t[1] === "dlx")) t.splice(0, 2);
    else break;
  }
  const base = basename(t[0]!);
  const words = [base];
  // A bare word after the program is its subcommand (npm test, cargo test, make build); a path or flag is not.
  if (t[1] === "-m" && t[2]) words.push("-m", t[2]);
  else if (t[1] && /^[a-z][\w:-]*$/.test(t[1])) {
    words.push(t[1]);
    if (t[1] === "run" && t[2] && /^[\w:.-]+$/.test(t[2])) words.push(t[2]);
  }
  const program = PACKAGE_MANAGERS.has(base) && words[1] ? `${base} ${words[1]}` : base;
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");
  const regex = `(?<![\\w-])${words.map(esc).join("\\s+")}(?=\\s|$)`;
  return { program, base, family: FAMILY.get(base) ?? base, regex };
}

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
