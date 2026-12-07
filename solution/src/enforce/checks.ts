// Checks that back a rule outside Claude (for people and CI). Fixed templates only; the plugin never writes project files itself:
// Claude applies a proposal with its own Edit/Write, which the user approves.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Rule } from "../store/schema.ts";
import { load } from "../store/store.ts";
import { hits, matchOf } from "./match.ts";
import { mdRules, recommended } from "./mdrules.ts";

export type Proposal = {
  file: string;
  /** manual: nothing can be applied by an edit; only the explanation counts. */
  kind: "create" | "edit" | "manual";
  content?: string;
  old_string?: string;
  new_string?: string;
  explain: string;
  /** For the user to run, never run by the plugin. */
  run?: string;
};

export const PMS = ["npm", "yarn", "pnpm", "bun"];
const bash = (r: Rule, command: string) => hits(r, { tool: "Bash", command });

/** The managers a rule forbids and the one it asks for. */
export function pmChoice(r: Rule): { banned: string[]; use?: string } {
  const banned = PMS.filter((p) => bash(r, `${p} install`));
  return { banned, use: recommended(r.text).find((w) => PMS.includes(w) && !banned.includes(w)) };
}

/** Rule ids end up inside a shell string and a script: only plain ones are ever generated into (or run from) a check. */
export const safeId = (r: Rule) => /^[\w-]+$/.test(r.id);

/** The preinstall script: "node -e <code>"; the code reads npm's user agent. */
export const preinstallScript = (use: string, id: string) => `node -e "if(!/^${use}\\//.test(process.env.npm_config_user_agent||'')){console.error('Use ${use} in this project (never-say-it-twice rule ${id})');process.exit(1)}"`;

function packageManager(root: string, r: Rule): Proposal[] {
  const { banned, use } = pmChoice(r);
  if (!banned.length || !use || !safeId(r)) return [];
  const file = "package.json";
  const manual = (explain: string): Proposal[] => [{ file, kind: "manual", explain }];
  if (!existsSync(join(root, file))) return manual(`There is no package.json, so there is nowhere to put a preinstall check for ${use}.`);
  const src = readFileSync(join(root, file), "utf8");
  const script = preinstallScript(use, r.id);
  if (/"preinstall"\s*:/.test(src)) return manual(`package.json already has a preinstall script. Add this check to it by hand: ${script}`);
  let isPrivate = false;
  try {
    isPrivate = JSON.parse(src).private === true;
  } catch {
    return manual("package.json is not valid JSON, so it was left alone.");
  }
  // a preinstall script also runs for everyone who installs a published package
  if (!isPrivate) return manual(`This package is not marked "private": true, so a preinstall check would also run for the people who install it from npm. Nothing was added. If this project is never published, add "private": true first, or add scripts.preinstall by hand: ${script}`);
  const at = /"scripts"\s*:\s*\{/.exec(src);
  if (!at || src.split(at[0]).length !== 2) return manual(`package.json has no single "scripts" block to extend. Add scripts.preinstall by hand: ${script}`);
  const indent = /\n([ \t]+)"/.exec(src)?.[1] ?? "  ";
  const last = /^\s*\}/.test(src.slice(at.index + at[0].length));
  return [{ file, kind: "edit", old_string: at[0], new_string: `${at[0]}\n${indent}${indent}"preinstall": ${JSON.stringify(script)}${last ? "" : ","}`, explain: `makes an install with anything but ${use} fail, for people and CI too` }];
}

/** What a rule asks of pushes: no push to main, no force push anywhere, or none to main. */
export const pushKinds = (r: Rule) => ({
  main: bash(r, "git push origin main") && !bash(r, "git push origin feature-x"),
  forceAny: bash(r, "git push --force origin feature-x"),
  forceMain: !bash(r, "git push --force origin feature-x") && bash(r, "git push --force origin main"),
});

/** True when the project already has git hooks of its own that a new hooksPath or file would replace. */
function hasOwnHooks(root: string): string | undefined {
  if (existsSync(join(root, ".husky"))) return ".husky/ (husky)";
  try {
    if (/hooksPath/i.test(readFileSync(join(root, ".git", "config"), "utf8"))) return "core.hooksPath (a hooks folder is already set)";
  } catch {
    /* no readable .git/config: nothing to protect */
  }
  if (existsSync(join(root, ".git", "hooks", "pre-push"))) return ".git/hooks/pre-push";
  return undefined;
}

/** The rules one pre-push hook covers: every active push rule of the project (with a plain id), and this one. */
export const pushGroup = (r: Rule, all: Rule[]): Rule[] => {
  const mine = pushKinds(r);
  if (!safeId(r) || (!mine.main && !mine.forceAny && !mine.forceMain)) return [];
  return all.filter((x) => x.id === r.id || (x.status === "active" && safeId(x) && Object.values(pushKinds(x)).some(Boolean)));
};

/** The hook's lines (the part to add by hand) and its whole text, generated from the group alone: this is also what S22 expects to find on disk. */
export function hookText(group: Rule[]): { body: string[]; content: string } {
  const kinds = group.map(pushKinds);
  const main = kinds.some((k) => k.main);
  const forceAny = kinds.some((k) => k.forceAny);
  const forceMain = !forceAny && kinds.some((k) => k.forceMain);
  const ids = group.map((x) => x.id).join(", ");
  const say = (m: string) => `echo "${m} (never-say-it-twice rule ${ids})" >&2; exit 1`;
  const body = [
    "zero=0000000000000000000000000000000000000000",
    "while read local_ref local_sha remote_ref remote_sha; do",
    '  case "$remote_ref" in refs/heads/main|refs/heads/master) main=1 ;; *) main=0 ;; esac',
    ...(main ? [`  [ "$main" = 1 ] && { ${say("Do not push to main")}; }`] : []),
    // a push to main is already refused above, so a force-to-main check would never run
    ...(forceAny || (forceMain && !main)
      ? [`  ${forceMain ? '[ "$main" = 1 ] && ' : ""}[ "$remote_sha" != "$zero" ] && [ "$local_sha" != "$zero" ] && { git merge-base --is-ancestor "$remote_sha" "$local_sha" 2>/dev/null; [ $? = 1 ]; } && { ${say(`Do not force push${forceMain ? " to main" : ""}`)}; }`]
      : []),
    "done",
  ];
  const content = ["#!/bin/sh", `# never-say-it-twice rules ${ids}: ${group.map((x) => x.text.replace(/\s+/g, " ")).join(" | ")}`, ...body, "exit 0", ""].join("\n");
  return { body, content };
}

/** One pre-push hook for every push rule of the project, so two rules never fight over the file. */
function pushHook(root: string, r: Rule, all: Rule[]): Proposal[] {
  const group = pushGroup(r, all);
  if (!group.length) return [];
  const ids = group.map((x) => x.id).join(", ");
  const { body, content } = hookText(group);
  const file = ".githooks/pre-push";
  const own = hasOwnHooks(root) ?? (existsSync(join(root, file)) ? `${file}` : undefined);
  if (own) return [{ file, kind: "manual", explain: `This project already has its own git hooks (${own}), so nothing is written over them. Add this check to your pre-push hook by hand (it reads the push list from stdin):\n${body.join("\n")}` }];
  return [{ file, kind: "create", content, explain: `refuses the push before it leaves the machine${group.length > 1 ? `; one hook for ${group.length} rules (${ids}): set backed_by on each` : ""}`, run: "chmod +x .githooks/pre-push && git config core.hooksPath .githooks" }];
}

/** Only a rule about committing or staging (not editing) is a job for .gitignore. */
const commitStyle = (r: Rule) => matchOf(r)?.tools?.length === 0 || (/\b(commit|stage|git add)\b/i.test(r.text) && !/\b(edit|modify|change|touch|write|delete)\b/i.test(r.text));

/** What the .gitignore entry adds. */
export const ENV_LINES = [".env", ".env.local", ".env.*.local"];

function envIgnore(root: string, r: Rule): Proposal[] {
  if (!commitStyle(r) || !matchOf(r)?.paths?.some((p) => p === ".env" || p.startsWith(".env."))) return [];
  const add = ENV_LINES.join("\n");
  const file = ".gitignore";
  const explain = "keeps env files (with secrets) out of every commit, for everyone; .env.example stays committable";
  const src = existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8") : undefined;
  if (src === undefined || !src.trim()) return [{ file, kind: "create", content: add + "\n", explain }];
  if (src.split("\n").some((l) => /^\/?\.env\*?$/.test(l.trim()))) return [{ file, kind: "manual", explain: ".gitignore already ignores .env: nothing to add." }];
  const last = src.trimEnd().split("\n").pop()!;
  if (src.split(last).length !== 2) return [{ file, kind: "manual", explain: `Add these lines to the end of .gitignore:\n${add}` }]; // the last line is not unique, so an Edit could not find it
  return [{ file, kind: "edit", old_string: last, new_string: `${last}\n${add}`, explain }];
}

/** What could back this rule: zero or more proposals. */
export function proposals(root: string, r: Rule, all?: Rule[]): Proposal[] {
  const rules = all ?? ((store) => [...store.rules, ...mdRules(root, store.rules)])(load(root));
  return [...packageManager(root, r), ...pushHook(root, r, rules), ...envIgnore(root, r)];
}

/** The ones an edit can apply. */
export const usable = (ps: Proposal[]) => ps.filter((p) => p.kind !== "manual");
