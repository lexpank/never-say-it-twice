import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { findFiles, parseLines } from "../src/curate/claudemd.ts";
import { compare, prep } from "../src/curate/compare.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { sessionStart } from "../src/hooks/session-start.ts";
import { handle } from "../src/hooks/io.ts";
import { postToolUse } from "../src/hooks/post-tool.ts";
import { prune } from "../src/curate/report.ts";
import { updateStats } from "../src/state/stats.ts";
import { allBytes, rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => {
  const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
  return { text: r.content[0]!.text, isError: !!r.isError };
};
const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const write = (root: string, rel: string, body: string) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString();
/** Pretend this machine first scanned n days ago (retire candidates count from then on). */
const sinceDaysAgo = (root: string, n: number) => {
  const f = join(memoryPaths(root).state, "curate.json");
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), since: daysAgo(n) }));
};

// T1: the parser

test("parser: list items and prose sentences are instruction lines; headings, fences, comments, tables are not", () => {
  const md = [
    "# Title",
    "Use pnpm for installs. Never push to main.",
    "- Run `npm test` before commit",
    "1. **Keep** diffs [small](http://x.y)",
    "```sh",
    "- not a rule inside a fence",
    "```",
    "<!-- a - comment line -->",
    "| a | b |",
    "- ok",
    "",
  ].join("\n");
  assert.deepEqual(
    parseLines(md, "CLAUDE.md").map((l) => [l.line, l.text]),
    [
      [2, "Use pnpm for installs."],
      [2, "Never push to main."],
      [3, "Run `npm test` before commit"],
      [4, "Keep diffs small"],
    ],
  );
});

test("parser: the work-log block (with or without a heading above it) and front matter are skipped", () => {
  const md = "# Repo\n- Keep it short\n\n## Work log\n<work-log>\n- Keep a log of everything\n</work-log>\n- Written after the block\n\n## Next\n- Real rule here\n";
  assert.deepEqual(parseLines(md).map((l) => l.text), ["Keep it short", "Real rule here"]);
  assert.deepEqual(parseLines("<work-log>\n- inside the block\n</work-log>\n- outside the block\n").map((l) => l.text), ["outside the block"]);
  assert.deepEqual(parseLines("---\npaths: src/**\n---\n- Use tabs here\n").map((l) => l.text), ["Use tabs here"]);
});

test("findFiles: root, .claude, nested (3 levels), rules; not node_modules, deep ones or CLAUDE.local.md", () => {
  const p = tempProject();
  for (const f of ["CLAUDE.md", ".claude/CLAUDE.md", "a/CLAUDE.md", "a/b/c/CLAUDE.md", "a/b/c/d/CLAUDE.md", "node_modules/x/CLAUDE.md", "CLAUDE.local.md", ".claude/rules/style.md", ".claude/rules/notes.txt"])
    write(p, f, "- x y\n");
  assert.deepEqual(findFiles(p), [".claude/CLAUDE.md", ".claude/rules/style.md", "CLAUDE.md", "a/CLAUDE.md", "a/b/c/CLAUDE.md"]);
});

// T2: compare

const PAIRS: [string, string, string | undefined][] = [
  ["Use npm for installs.", "Use pnpm, not npm: npm breaks the workspace", "conflict"],
  ["Use npm for installs.", "We use pnpm for installs", "conflict"],
  ["Use yarn", "Use npm", "conflict"],
  ["Use pnpm, not npm", "Use pnpm instead of npm", "duplicate"],
  ["Use pnpm for installs", "Always use pnpm for installs", "duplicate"],
  ["Don't use npm", "Use pnpm, not npm", undefined],
  ["Use npm for installs", "Use yarn for CI caching", undefined],
  ["Use tabs for indentation", "Indent with spaces", "conflict"],
  ["Indent with spaces, never tabs", "Use tabs", "conflict"],
  ["Use tabs", "Use tabs for indentation", undefined],
  ["Use single quotes", "Use double quotes in strings", "conflict"],
  ["Always use semicolons", "No semicolons", "conflict"],
  ["Prefer default exports", "Prefer named exports", "conflict"],
  ["Use a REST API for the backend", "Use GraphQL for the backend", undefined],
  ["Write function components", "Write class components", "conflict"],
  ["Test with jest", "Test with vitest", "conflict"],
  ["Never push to main", "Don't push to main", "duplicate"],
  ["Never push to main", "Always push to main", "conflict"],
  ["Never commit secrets", "Always commit the lockfile", undefined],
  ["Always run lint before committing", "Never run lint before committing", "conflict"],
  ["Run the tests before every commit", "Always run the tests before a commit", "duplicate"],
  ["Keep functions short", "Keep functions short.", "duplicate"],
  ["Use pytest", "Use unittest", "conflict"],
  ["Use uv for python packages", "Use pip for python packages", "conflict"],
  ["The API lives in src/api", "Deploys happen on Fridays", undefined],
  ["Write commit messages in English", "Document public functions with JSDoc", undefined],
  ["Database migrations live in db/migrations and run on deploy", "Migrations in db/migrations run automatically on deploy", undefined],
  ["Format code with prettier before review", "Review pull requests within one day", undefined],
  ["Keep the API client in src/api/client", "API client code must stay thin", undefined],
  ["Never mock the database in tests", "Always mock the database in tests", "conflict"],
  ["Use bun to run scripts", "Scripts run with bun", "duplicate"],
  // S5.1 row 1: lines that only look alike. Nothing here may be called a duplicate or a clash.
  ["Use pnpm.", "Run `pnpm install` after pulling the latest changes.", undefined],
  ["Push directly to main for hotfixes", "Never push to main", undefined],
  ["Never use `any` in TypeScript.", "It uses Next.js 14, TypeScript and Postgres.", undefined],
  ["Use TypeScript for all new files.", "Never use `any` in TypeScript.", undefined],
  ["Don't write snapshot tests", "Always write tests for new features", undefined],
  ["Indent with 2 spaces.", "Production deploys are manual approvals in the Actions tab.", undefined],
  ["Use spaces in file names? no, use kebab-case", "Indent with tabs", undefined],
  ["Don't add npm deps without asking", "Use npm for installs", undefined],
  ["Use REST for public endpoints.", "The internal admin API uses GraphQL.", undefined],
  ["Use `pnpm test --filter <pkg>` to test one package.", "Don't write tests for generated code in `packages/api/src/generated/`.", undefined],
  ["Restart service 1 with `pnpm --filter svc1 restart` after config changes.", "Restart service 2 with `pnpm --filter svc2 restart` after config changes.", undefined],
  ["Don't run `npm test` in CI", "Use npm for installs", undefined],
  ["Use pnpm, not npm", "Run `npm test` before pushing.", undefined],
  ["Use pnpm, not npm", "Use npm for installs; never commit `yarn.lock`.", "conflict"],
  ["Use pnpm for package management", "Use npm for installs; never commit `yarn.lock`.", "conflict"],
  ["Use pnpm for package management", "Run `npm test` before pushing.", undefined],
  ["Use npm for installs", "Use bun for scripts; publish with npm", undefined],
];

test("compare: the reason counts for the alternatives (\"npm breaks the workspace\"), not for the words", () => {
  const line = prep("Use npm for installs; never commit `yarn.lock`.");
  for (const [text, why] of [
    ["Use pnpm for installs; npm breaks the workspace", ""],
    ["We switched to pnpm; npm breaks the workspace", ""],
    ["We switched to pnpm", "npm breaks the workspace"],
    ["Use pnpm", "npm breaks the workspace"],
    ["We moved from npm to pnpm", ""],
  ] as const) {
    assert.equal(compare(prep(text, why), line), "conflict", `${text} / ${why}`);
    assert.equal(compare(prep(text, why), prep("Run `npm test` before pushing.")), undefined, `${text} / test`);
  }
});

test("compare: a line with a different number is a different line", () => {
  assert.equal(compare(prep("Service 1 lives in packages/svc1 and owns its migrations"), prep("Service 2 lives in packages/svc2 and owns its migrations")), undefined);
  assert.equal(compare(prep("Service 1 lives in packages/svc1 and owns its migrations"), prep("Service 1 lives in packages/svc1 and owns its migrations.")), "duplicate");
});

test("words: stopwords go after stemming, camelCase stays whole, -ing is cut", () => {
  assert.deepEqual([...prep("It uses TypeScript, testing and running").w].sort(), ["test", "typescript"]);
});

for (const [a, b, want] of PAIRS) {
  test(`compare: ${a} | ${b} -> ${want ?? "nothing"}`, () => {
    assert.equal(compare(prep(a), prep(b)), want);
    assert.equal(compare(prep(b), prep(a)), want, "symmetric");
  });
}

// T3: remember / update_rule

test("remember: a CLAUDE.md line that says the opposite is named with file:line, the text and the action", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", "# Notes\n\n- Be nice.\n- Use npm for installs.\n");
  const r = call("remember", { text: "Use pnpm, not npm", why: "npm breaks the workspace" }, p).text;
  assert.match(r, /^remembered /);
  assert.match(r, /Conflicts:\n- CLAUDE\.md:4 "Use npm for installs\." may contradict the new rule r_\w+\. Check with the user, then replace that line \(Edit\)\./);
  assert.doesNotMatch(r, /Duplicates:/);
});

test("remember: memory conflicts list the id; no hits means no section; at most 3 hits; saying it again checks nothing", () => {
  const p = tempProject();
  put(p, rule({ id: "r_old", text: "Use npm for installs" }));
  const r = call("remember", { text: "Use pnpm, not npm" }, p).text;
  assert.match(r, /Conflicts:\n- \[r_old\] "Use npm for installs" may contradict the new rule r_\w+\..*update_rule with id r_old/);
  assert.doesNotMatch(call("remember", { text: "Deploys happen on Fridays" }, p).text, /Conflicts|Duplicates/);
  assert.match(call("remember", { text: "Use pnpm, not npm" }, p).text, /^already remembered/);
  const q = tempProject();
  write(q, "CLAUDE.md", ["- Use yarn", "- Use npm", "- Use bun", "- Use pip"].join("\n"));
  const many = call("remember", { text: "Use pnpm" }, q).text;
  assert.equal((many.match(/^- CLAUDE\.md:/gm) ?? []).length, 3);
});

test("remember: replaces silences the replaced rule; a duplicate in CLAUDE.md is listed as Duplicates", () => {
  const p = tempProject();
  put(p, rule({ id: "r_old", text: "Use npm for installs" }));
  write(p, "CLAUDE.md", "- Never push to main.\n");
  const r = call("remember", { text: "Use pnpm, not npm", replaces: ["r_old"] }, p).text;
  assert.doesNotMatch(r, /r_old\] "Use npm/);
  assert.match(call("remember", { text: "Don't push to main" }, p).text, /Duplicates:\n- CLAUDE\.md:1 "Never push to main\." says the same\. CLAUDE\.md already says this: forget r_\w+\./);
});

test("update_rule: a changed text is checked, a change of why is not", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", "- Use npm for installs.\n");
  put(p, rule({ id: "r_a", text: "Deploys happen on Fridays" }));
  assert.doesNotMatch(call("update_rule", { id: "r_a", why: "because" }, p).text, /Conflicts/);
  assert.match(call("update_rule", { id: "r_a", text: "Use pnpm, not npm" }, p).text, /Conflicts:\n- CLAUDE\.md:1 "Use npm for installs\."/);
});

// T5/T6: curate, hint, retire, prune

const MESSY = [
  "# Project",
  "- Use npm for installs.",
  "- Use pnpm for installs.",
  "- Never push to main.",
  "- Don't push to main.",
  "- Old script lives in scripts/gone.sh",
  "- Checkout code lives in src/pages/checkout/",
  "- Use the staging API for now",
  "- Be kind.",
  "",
].join("\n");

function messy() {
  const p = tempProject();
  mkdirSync(join(p, "src", "pages", "checkout"), { recursive: true });
  write(p, "CLAUDE.md", MESSY);
  return p;
}

test("curate: a messy CLAUDE.md lists every issue type with exact edits", () => {
  const p = messy();
  put(p, rule({ id: "r_never", text: "Run the integration suite", scope: { paths: ["src/x/**"] }, when: daysAgo(70) }), rule({ id: "r_dup", text: "Never push to main" }));
  call("curate", {}, p);
  sinceDaysAgo(p, 70);
  const r = call("curate", {}, p).text;
  assert.match(r, /Duplicates:\n1\. CLAUDE\.md:5 "Don't push to main\." repeats CLAUDE\.md:4 "Never push to main\."\. Edit CLAUDE\.md: delete the line "- Don't push to main\." \(keep CLAUDE\.md:4\)/);
  assert.match(r, /CLAUDE\.md:4 "Never push to main\." repeats rule \[r_dup\]\. CLAUDE\.md already says it: forget r_dup/);
  assert.match(r, /Contradictions:\n\d+\. CLAUDE\.md:2 "- Use npm for installs\." may contradict CLAUDE\.md:3 "- Use pnpm for installs\."/);
  assert.match(r, /CLAUDE\.md:6 .* names scripts\/gone\.sh, which no longer exists/);
  assert.match(r, /Belongs in scoped memory:\n\d+\. CLAUDE\.md:7 .* remember it with paths \["src\/pages\/checkout\/\*\*"\]/);
  assert.match(r, /Temporary lines:\n\d+\. CLAUDE\.md:8 "- Use the staging API for now"/);
  assert.match(r, /Rules that never came up:\n\d+\. \[r_never\] .* 70 days ago .* status "retired"/);
  assert.match(call("curate", {}, tempProject()).text, /Nothing to tidy/);
});

test("retire candidates: 60 days old, scoped, never surfaced; not a surfaced one, a young one or a project-wide one", () => {
  const p = tempProject();
  put(p, rule({ id: "r_a", text: "Alpha rule", scope: { paths: ["src/a/**"] }, when: daysAgo(61) }), rule({ id: "r_b", text: "Beta rule", scope: { commands: ["\\bmake\\b"] }, when: daysAgo(90) }), rule({ id: "r_c", text: "Gamma rule", scope: { paths: ["src/c/**"] }, when: daysAgo(30) }), rule({ id: "r_d", text: "Delta rule", when: daysAgo(90) }));
  updateStats(p, (s) => {
    s["r_b"] = { surfaced: 2 };
    s["r_e"] = { surfaced: 0, violations: 1 };
  });
  put(p, rule({ id: "r_e", text: "Epsilon rule", scope: { paths: ["src/e/**"] }, when: daysAgo(90) }));
  assert.doesNotMatch(call("curate", {}, p).text, /\[r_a\]/, "a fresh machine has no history: nothing is old yet");
  sinceDaysAgo(p, 100);
  const r = call("curate", {}, p).text;
  assert.match(r, /\[r_a\]/);
  assert.doesNotMatch(r, /\[r_[bcde]\]/);
  assert.equal(load(p).rules.length, 5, "never automatic");
});

test("the CLAUDE.md scan is cached by mtime and a change is seen", () => {
  const p = messy();
  put(p, rule({ text: "Be kind to reviewers" }));
  call("curate", {}, p);
  const f = join(memoryPaths(p).state, "curate.json");
  const cached = JSON.parse(readFileSync(f, "utf8"));
  cached.lines[0].text = "Cached marker line here";
  writeFileSync(f, JSON.stringify(cached));
  const t = new Date();
  utimesSync(join(p, "CLAUDE.md"), t, t); // same mtime as scanned: the cache is used
  assert.ok(JSON.parse(readFileSync(f, "utf8")).lines[0].text.startsWith("Cached"));
  write(p, "CLAUDE.md", MESSY + "- Sign commits always.\n");
  call("curate", {}, p);
  assert.doesNotMatch(readFileSync(f, "utf8"), /Cached marker/);
});

