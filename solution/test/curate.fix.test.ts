// S5.1: precision over recall. Realistic CLAUDE.md files (test/fixtures) must come out clean; the pnpm case must be found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { mutate } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { findFiles, scan } from "../src/curate/claudemd.ts";
import { afterEdit, curate, hint } from "../src/curate/report.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";

const call = (name: string, args: Record<string, unknown>, root: string) => runTool(TOOLS.find((t) => t.name === name)!, args, root).content[0]!.text;
const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const write = (root: string, rel: string, body: string) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const fixture = (root: string, name: string) => copyFileSync(join(import.meta.dirname, "fixtures", name), join(root, "CLAUDE.md"));
const issues = (r: string) => r.match(/^(Duplicates|Contradictions|Stale lines)/gm) ?? [];

function nextjs() {
  const p = tempProject();
  mkdirSync(join(p, "apps", "api"), { recursive: true });
  fixture(p, "nextjs.CLAUDE.md");
  put(p, rule({ text: "Be kind to reviewers" })); // a memory folder, so the hint may speak
  return p;
}

function monorepo() {
  const p = tempProject();
  for (const d of ["web", "api/src/generated", "api/src/schemas", "api/src/graphql", "shared", "web/src/components/ui", "svc1", "svc2", "svc3"]) mkdirSync(join(p, "packages", d), { recursive: true });
  write(p, "packages/shared/src/log.ts", "");
  fixture(p, "monorepo.CLAUDE.md");
  put(p, rule({ text: "Be kind to reviewers" }));
  return p;
}

test("a 40-line Next.js CLAUDE.md: no hint, and /tidy lists only the two genuine items", () => {
  const p = nextjs();
  assert.equal(hint(p), "");
  const r = curate(p);
  assert.deepEqual(issues(r), []);
  assert.match(r, /Belongs in scoped memory:\n1\. CLAUDE\.md:\d+ .*apps\/api/);
  assert.match(r, /Temporary lines:\n2\. .*For now, skip the e2e tests/);
  assert.equal((r.match(/^\d+\. /gm) ?? []).length, 2);
});

test("a monorepo CLAUDE.md: the number-only twins (service 1, 2, 3) are not duplicates, nothing contradicts, nothing is stale", () => {
  const p = monorepo();
  assert.equal(hint(p), "");
  const r = curate(p);
  assert.deepEqual(issues(r), []);
  assert.doesNotMatch(r, /Related|names Next\.js|console\.log which/);
  assert.match(r, /Temporary lines:/);
  assert.match(r, /about packages\/api\/src\/generated/);
  assert.doesNotMatch(r, /CLAUDE\.md:7 /, "a line naming three folders is about none of them");
});

for (const [text, why] of [
  ["Use pnpm, not npm", ""],
  ["Use pnpm for installs; npm breaks the workspace", ""],
  ["We switched to pnpm; npm breaks the workspace", ""],
  ["We switched to pnpm", "npm breaks the workspace"],
  ["Use pnpm for package management", ""],
]) {
  test(`remember "${text}" ${why}: exactly one hit, the install line, not the test line`, () => {
    const p = nextjs();
    const r = call("remember", { text, ...(why ? { why } : {}) }, p);
    assert.equal((r.match(/may contradict/g) ?? []).length, 1, r);
    assert.match(r, /Conflicts:\n- CLAUDE\.md:15 "Use npm for installs; never commit `yarn\.lock`\." may contradict/);
    assert.doesNotMatch(r, /Run `npm test`|Duplicates:/);
  });
}

test("remember: none of the look-alike lines in the fixtures is reported", () => {
  const p = monorepo();
  for (const text of ["Use pnpm.", "Push directly to main for hotfixes", "Don't write snapshot tests", "Don't add npm deps without asking", "Use REST for the public API", "Never use `any` in TypeScript"]) {
    const r = call("remember", { text }, p);
    assert.doesNotMatch(r, /Conflicts:|Duplicates:/, `${text}\n${r}`);
  }
});

test("a repeat of the CLAUDE.md line is kept as the record", () => {
  const p = nextjs();
  const r = call("remember", { text: "Always run lint before committing" }, p);
  assert.match(r, /Duplicates:\n- CLAUDE\.md:\d+ .* kept as the record of who\/when\/why/);
  assert.doesNotMatch(r, /forget/);
});

test("/tidy quotes the raw line, so it is a valid Edit old_string; a sentence of a prose line is named as one", () => {
  const p = tempProject();
  const md = ["- **Use** [npm](https://x.y) for installs.", "- Use pnpm for installs.", "Keep it short. For now, skip the e2e tests. Sign your commits."].join("\n");
  write(p, "CLAUDE.md", md + "\n");
  put(p, rule({ text: "Be kind to reviewers" }));
  const r = curate(p);
  for (const raw of ["- **Use** [npm](https://x.y) for installs.", "- Use pnpm for installs."]) {
    assert.ok(r.includes(`"${raw}"`) && md.includes(raw), raw);
  }
  assert.match(r, /delete the sentence "For now, skip the e2e tests\." from line 3/);
  const long = `- Use pnpm for installs and ${"really ".repeat(30)}everything.\n- Use npm for installs and ${"really ".repeat(30)}everything.`;
  write(p, "CLAUDE.md", long);
  const q = curate(p);
  for (const l of long.split("\n")) assert.ok(q.includes(`"${l}"`), "never shortened");
});

test("stale: Next.js, console.log and a negated yarn.lock are not paths; a bare file git saw go away is", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", ["- It uses Next.js and Node.js.", "- Never use console.log here.", "- Use npm; never commit `yarn.lock`.", "- Edit scripts/gone.sh by hand."].join("\n") + "\n");
  put(p, rule({ text: "Be kind to reviewers" }));
  const r = curate(p);
  assert.match(r, /names scripts\/gone\.sh/);
  assert.equal((r.match(/no longer exists/g) ?? []).length, 1);
});

test("temporary: only dates, 'for now', 'temporary' and 'until ... is fixed'", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", ["- Never merge until CI is green.", "- We currently support Node 18.", "- Skip lint until 2026-12-15.", "- This is temporary: use the mirror.", "- Skip it until the login bug is fixed."].join("\n") + "\n");
  put(p, rule({ text: "Be kind to reviewers" }));
  const r = curate(p);
  assert.equal((r.match(/looks temporary/g) ?? []).length, 3);
  assert.doesNotMatch(r, /CI is green|currently/);
});

test("scoped: one item per line, at the common folder; three folders or more is skipped", () => {
  const p = tempProject();
  for (const d of ["apps/web", "apps/api", "libs/a", "libs/b", "libs/c"]) mkdirSync(join(p, d), { recursive: true });
  write(p, "CLAUDE.md", ["- Web code is in `apps/web/` and `apps/api/`.", "- Shared code is in `libs/a/`, `libs/b/` and `libs/c/`."].join("\n") + "\n");
  put(p, rule({ text: "Be kind to reviewers" }));
  const r = curate(p);
  assert.equal((r.match(/is about/g) ?? []).length, 1);
  assert.match(r, /is about apps\. remember it with paths \["apps\/\*\*"\]/);
});

test("a symlinked CLAUDE.md -> AGENTS.md is read; a symlinked folder is not followed", () => {
  const p = tempProject();
  write(p, "AGENTS.md", "- Use npm for installs.\n");
  symlinkSync("AGENTS.md", join(p, "CLAUDE.md"));
  mkdirSync(join(p, "real"));
  symlinkSync(join(p, "real"), join(p, "CLAUDE.md-dir"));
  symlinkSync(join(p, "real"), join(p, "sub"));
  write(p, "real/CLAUDE.md", "- x y\n");
  assert.deepEqual(findFiles(p), ["CLAUDE.md", "real/CLAUDE.md"]);
  put(p, rule({ text: "Be kind to reviewers" }));
  assert.match(call("remember", { text: "Use pnpm, not npm" }, p), /CLAUDE\.md:1 "Use npm for installs\."/);
});

test("the cap only limits line-against-line checks: line 601 is still checked on remember, and the report says so", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", Array.from({ length: 600 }, (_, i) => `- Rule number ${i} about topic${"x".repeat(i % 7)}${i} zzz${i}`).join("\n") + "\n- Use npm for installs.\n");
  put(p, rule({ text: "Be kind to reviewers" }));
  assert.equal(scan(p).lines.length, 601);
  assert.match(call("remember", { text: "Use pnpm, not npm" }, p), /CLAUDE\.md:601 "Use npm for installs\."/);
  assert.match(curate(p), /Line-against-line checks covered the first 400 lines only\./);
});

test("the scan cache notices a same-mtime change of size", () => {
  const p = tempProject();
  put(p, rule({ text: "Be kind to reviewers" }));
  write(p, "CLAUDE.md", "- Use npm for installs.\n");
  const t = new Date(1_700_000_000_000);
  const stamp = () => import("node:fs").then((fs) => fs.utimesSync(join(p, "CLAUDE.md"), t, t));
  return stamp().then(async () => {
    assert.equal(scan(p).lines[0]!.text, "Use npm for installs.");
    write(p, "CLAUDE.md", "- Use pnpm for all installs.\n");
    await stamp();
    assert.equal(scan(p).lines[0]!.text, "Use pnpm for all installs.");
  });
});

test("the SessionStart hint speaks again only when the issues changed", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Use pnpm for installs.\n");
  put(p, rule({ text: "Be kind to reviewers" }));
  assert.match(hint(p), /1 contradiction/);
  const f = join(memoryPaths(p).state, "curate.json");
  const aged = () => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), hintAt: new Date(Date.now() - 3 * 864e5).toISOString() }));
  aged();
  assert.equal(hint(p), "", "a day later but nothing new");
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Use pnpm for installs.\n- Use bun to run scripts.\n- Scripts run with bun.\n");
  aged();
  assert.match(hint(p), /1 duplicate, 1 contradiction/);
});

const note = (p: string, tool: string, input: Record<string, unknown>) => afterEdit(p, { file_path: join(p, "CLAUDE.md"), ...input });
const ctx = (o: ReturnType<typeof afterEdit>) => (o?.hookSpecificOutput as { additionalContext: string } | undefined)?.additionalContext ?? "";

test("PostToolUse: a Write that adds one clean line to a messy file is quiet; the old issues are not 'added'", () => {
  const p = tempProject();
  put(p, rule({ text: "Be kind to reviewers" }));
  const old = "- Use npm for installs.\n- Use pnpm for installs.\n- Be nice.\n";
  write(p, "CLAUDE.md", old);
  scan(p); // the state before the edit
  const now = old + "- Sign your commits.\n";
  write(p, "CLAUDE.md", now);
  assert.equal(note(p, "Write", { content: now }), undefined);
  const more = now + "- Use yarn for installs.\n";
  write(p, "CLAUDE.md", more);
  assert.equal((ctx(note(p, "Write", { content: more })).match(/may now contradict/g) ?? []).length, 2);
});

test("PostToolUse: an Edit counts the lines new_string adds over old_string; a pair of added lines is told once", () => {
  const p = tempProject();
  put(p, rule({ text: "Be kind to reviewers" }));
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Be nice.\n- Use pnpm for installs.\n- Use yarn for installs.\n");
  const quiet = note(p, "Edit", { old_string: "- Use npm for installs.", new_string: "- Use npm for installs.\n- Be nice." });
  assert.equal(quiet, undefined);
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Use pnpm for installs.\n- Use yarn for installs.\n");
  const c = ctx(note(p, "Edit", { old_string: "- Be nice.", new_string: "- Use pnpm for installs.\n- Use yarn for installs." }));
  assert.equal((c.match(/may now contradict/g) ?? []).length, 3, c); // pnpm-npm, yarn-npm, yarn-pnpm, each once
});

test("PostToolUse on MultiEdit goes through the same check", () => {
  const p = tempProject();
  put(p, rule({ text: "Be kind to reviewers" }));
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Use pnpm for installs.\n");
  const c = ctx(note(p, "MultiEdit", { edits: [{ old_string: "x", new_string: "- Use pnpm for installs." }] }));
  assert.match(c, /may now contradict/);
});

test("the built hook still answers for Edit of CLAUDE.md", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Use pnpm for installs.\n");
  const r = runHook("post-tool-use", { session_id: "s1", cwd: p, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: join(p, "CLAUDE.md"), new_string: "- Use pnpm for installs." }, tool_response: {} }, p);
  assert.match(r.json.hookSpecificOutput.additionalContext, /may now contradict/);
});
