// Checks that back a rule outside Claude (for people and CI). Fixed templates only; the plugin never writes project files itself:
// Claude applies a proposal with its own Edit/Write, which the user approves.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Rule } from "../store/schema.ts";
import { hits, matchOf } from "./match.ts";
import { recommended } from "./mdrules.ts";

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

const PMS = ["npm", "yarn", "pnpm", "bun"];
const bash = (r: Rule, command: string) => hits(r, { tool: "Bash", command });

function packageManager(root: string, r: Rule): Proposal[] {
  const banned = PMS.filter((p) => bash(r, `${p} install`));
  const use = recommended(r.text).find((w) => PMS.includes(w) && !banned.includes(w));
  if (!banned.length || !use) return [];
  const file = "package.json";
  const manual = (explain: string): Proposal[] => [{ file, kind: "manual", explain }];
  if (!existsSync(join(root, file))) return manual(`There is no package.json, so there is nowhere to put a preinstall check for ${use}.`);
  const src = readFileSync(join(root, file), "utf8");
  const script = `node -e "if(!/^${use}\\//.test(process.env.npm_config_user_agent||''))throw new Error('Use ${use} in this project (never-say-it-twice rule ${r.id})')"`;
  if (/"preinstall"\s*:/.test(src)) return manual(`package.json already has a preinstall script. Add this check to it by hand: ${script}`);
  const at = /"scripts"\s*:\s*\{/.exec(src);
  if (!at || src.split(at[0]).length !== 2) return manual(`package.json has no single "scripts" block to extend. Add scripts.preinstall by hand: ${script}`);
  const indent = /\n([ \t]+)"/.exec(src)?.[1] ?? "  ";
  const last = /^\s*\}/.test(src.slice(at.index + at[0].length));
  return [{ file, kind: "edit", old_string: at[0], new_string: `${at[0]}\n${indent}${indent}"preinstall": ${JSON.stringify(script)}${last ? "" : ","}`, explain: `makes an install with anything but ${use} fail, for people and CI too` }];
}

function pushHook(r: Rule): Proposal[] {
  const pushMain = bash(r, "git push origin main") && !bash(r, "git push origin feature-x");
  const forceAny = bash(r, "git push --force origin feature-x");
  const forceMain = !forceAny && bash(r, "git push --force origin main");
  if (!pushMain && !forceAny && !forceMain) return [];
  const say = (m: string) => `echo "${m} (never-say-it-twice rule ${r.id})" >&2; exit 1`;
  const lines = [
    "#!/bin/sh",
    `# never-say-it-twice rule ${r.id}: ${r.text.replace(/\s+/g, " ")}`,
    "zero=0000000000000000000000000000000000000000",
    "while read local_ref local_sha remote_ref remote_sha; do",
    '  case "$remote_ref" in refs/heads/main|refs/heads/master) main=1 ;; *) main=0 ;; esac',
    ...(pushMain ? [`  [ "$main" = 1 ] && { ${say("Do not push to main")}; }`] : []),
    ...(forceAny || forceMain
      ? [`  ${forceMain ? '[ "$main" = 1 ] && ' : ""}[ "$remote_sha" != "$zero" ] && [ "$local_sha" != "$zero" ] && ! git merge-base --is-ancestor "$remote_sha" "$local_sha" 2>/dev/null && { ${say(`Do not force push${forceMain ? " to main" : ""}`)}; }`]
      : []),
    "done",
    "exit 0",
    "",
  ];
  return [{ file: ".githooks/pre-push", kind: "create", content: lines.join("\n"), explain: "refuses the push before it leaves the machine, for anyone who turns the hooks on", run: "chmod +x .githooks/pre-push && git config core.hooksPath .githooks" }];
}

function envIgnore(root: string, r: Rule): Proposal[] {
  if (!matchOf(r)?.paths?.some((p) => p === ".env" || p.startsWith(".env."))) return [];
  const add = ".env\n.env.*\n!.env.example";
  const src = existsSync(join(root, ".gitignore")) ? readFileSync(join(root, ".gitignore"), "utf8") : undefined;
  const explain = "keeps env files out of every commit, for everyone";
  if (src === undefined) return [{ file: ".gitignore", kind: "create", content: add + "\n", explain }];
  if (src.split("\n").some((l) => l.trim() === ".env")) return [{ file: ".gitignore", kind: "manual", explain: ".gitignore already ignores .env: nothing to add." }];
  if (src.length > 4000) return [{ file: ".gitignore", kind: "manual", explain: `Add these lines to the end of .gitignore:\n${add}` }];
  return [{ file: ".gitignore", kind: "edit", old_string: src.trimEnd(), new_string: `${src.trimEnd()}\n${add}`, explain }];
}

/** What could back this rule: zero or more proposals. */
export function proposals(root: string, r: Rule): Proposal[] {
  return [...packageManager(root, r), ...pushHook(r), ...envIgnore(root, r)];
}

/** The ones an edit can apply. */
export const usable = (ps: Proposal[]) => ps.filter((p) => p.kind !== "manual");
