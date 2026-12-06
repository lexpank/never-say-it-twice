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

// T4: PostToolUse re-check

const post = (p: string, tool: string, input: Record<string, unknown>) =>
  runHook("post-tool-use", { session_id: "s1", cwd: p, hook_event_name: "PostToolUse", tool_name: tool, tool_input: input, tool_response: {} }, p);

test("PostToolUse Edit/Write of CLAUDE.md: an added contradicting line gives one note; a clean edit gives nothing", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Be kind.\n");
  const file = join(p, "CLAUDE.md");
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Be kind.\n- Use pnpm for installs.\n");
  const r = post(p, "Edit", { file_path: file, old_string: "- Be kind.", new_string: "- Be kind.\n- Use pnpm for installs." });
  assert.equal(r.json.hookSpecificOutput.hookEventName, "PostToolUse");
  const c = r.json.hookSpecificOutput.additionalContext as string;
  assert.match(c, /CLAUDE\.md:3 "Use pnpm for installs\." may now contradict CLAUDE\.md:1 "Use npm for installs\."/);
  assert.equal((c.match(/may now contradict/g) ?? []).length, 1);
  write(p, "CLAUDE.md", "- Use npm for installs.\n- Be kind.\n- Sign commits.\n");
  assert.equal(post(p, "Write", { file_path: file, content: "- Use npm for installs.\n- Be kind.\n- Sign commits.\n" }).stdout, "");
  assert.equal(post(p, "Edit", { file_path: join(p, "src.ts"), new_string: "- Use pnpm for installs." }).stdout, "", "not an instruction file");
});

test("PostToolUse: an added line that contradicts a remembered rule names the rule", () => {
  const p = tempProject();
  put(p, rule({ id: "r_x", text: "Never push to main" }));
  write(p, "CLAUDE.md", "- Always push to main.\n");
  const c = post(p, "Write", { file_path: join(p, "CLAUDE.md"), content: "- Always push to main.\n" }).json.hookSpecificOutput.additionalContext;
  assert.match(c, /CLAUDE\.md:1 "Always push to main\." may now contradict \[r_x\] "Never push to main"/);
});

test("PostToolUse on Bash and own tools still work next to the CLAUDE.md check", async () => {
  const p = tempProject();
  const own = "mcp__plugin_never-say-it-twice_memory__remember";
  const out = JSON.parse(await handle(JSON.stringify({ cwd: p, tool_name: own, tool_response: "remembered [r_abcd2345] Use tabs · whole project" }), postToolUse));
  assert.match(out.systemMessage, /📌 remembered/);
  assert.equal(await handle(JSON.stringify({ cwd: p, tool_name: "Bash", tool_input: { command: "ls" }, tool_response: { stdout: "" } }), postToolUse), "");
});

const start = (p: string, source = "startup") => runHook("session-start", { session_id: "s1", cwd: p, hook_event_name: "SessionStart", source }, p);

test("SessionStart hint: one line with the counts, at most once a day", () => {
  const p = messy();
  put(p, rule({ text: "Be kind to reviewers" }));
  const first = start(p).json.hookSpecificOutput.additionalContext as string;
  assert.match(first, /CLAUDE\.md has 3 issues \(1 duplicate, 1 contradiction, 1 stale line\)\. Run \/tidy when convenient\./);
  assert.doesNotMatch(start(p).json.hookSpecificOutput.additionalContext, /Run \/tidy/);
  // A day later it may speak again.
  const f = join(memoryPaths(p).state, "curate.json");
  const c = JSON.parse(readFileSync(f, "utf8"));
  c.hintAt = daysAgo(2);
  writeFileSync(f, JSON.stringify(c));
  assert.doesNotMatch(start(p).json.hookSpecificOutput.additionalContext, /Run \/tidy/, "a day later, but the issues are the same");
  write(p, "CLAUDE.md", MESSY + "- Use yarn for installs.\n");
  c.hintAt = daysAgo(2);
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), hintAt: c.hintAt }));
  assert.match(start(p).json.hookSpecificOutput.additionalContext, /Run \/tidy/);
  assert.doesNotMatch(start(p, "compact").json.hookSpecificOutput.additionalContext, /Run \/tidy/);
});

test("SessionStart hint: a clean CLAUDE.md is quiet; no memory folder means no hint and no files", () => {
  const p = tempProject();
  write(p, "CLAUDE.md", "- Be kind.\n");
  put(p, rule({ text: "Sign commits" }));
  assert.doesNotMatch(start(p).json.hookSpecificOutput.additionalContext, /tidy/);
  const q = messy();
  const r = start(q);
  assert.doesNotMatch(r.stdout, /tidy/);
  assert.equal(allBytes(q).includes("curate.json"), false);
});

test("prune: expired, retired and superseded rules ended over 90 days ago go (with an audit line); the rest stay", () => {
  const p = tempProject();
  const ended = (n: number) => ({ at: daysAgo(n), why: "x" });
  put(p,
    rule({ id: "r_e", text: "Expired old", status: "expired", ended: ended(91) }),
    rule({ id: "r_r", text: "Retired old", status: "retired", ended: ended(120) }),
    rule({ id: "r_s", text: "Superseded old", status: "superseded", ended: ended(100) }),
    rule({ id: "r_y", text: "Expired young", status: "expired", ended: ended(89) }),
    rule({ id: "r_n", text: "Expired no ended", status: "expired" }),
    rule({ id: "r_a", text: "Active old", when: daysAgo(400) }));
  assert.deepEqual(prune(p).sort(), ["r_e", "r_r", "r_s"]);
  assert.deepEqual(load(p).rules.map((r) => r.id).sort(), ["r_a", "r_n", "r_y"]);
  assert.match(readFileSync(memoryPaths(p).log, "utf8"), /"event":"prune","removed":\["r_e","r_r","r_s"\]/);
  assert.deepEqual(prune(p), []);
});

test("SessionStart prunes on startup and resume, not on compact", () => {
  const p = tempProject();
  const old = () => put(p, rule({ id: "r_old", text: "Old one", status: "expired", ended: { at: daysAgo(200), why: "x" } }));
  old();
  start(p, "compact");
  assert.equal(load(p).rules.length, 1);
  start(p, "resume");
  assert.equal(load(p).rules.length, 0);
});

// T8: secrets

test("secrets: a CLAUDE.md line holding a secret is scrubbed in every reply, note and cache", () => {
  const p = tempProject();
  const s = fakeSecrets()[0]!.value;
  write(p, "CLAUDE.md", `- Use npm for installs with the token ${s}\n`);
  put(p, rule({ text: "Keep it tidy" }));
  const rem = call("remember", { text: "Use pnpm, not npm for installs" }, p).text;
  assert.match(rem, /Conflicts:/);
  const rep = call("curate", {}, p).text;
  const note = JSON.stringify(post(p, "Write", { file_path: join(p, "CLAUDE.md"), content: `- Use npm for installs with the token ${s}\n` }).json);
  for (const out of [rem, rep, note]) assert.equal(out.includes(s), false);
  assert.equal(allBytes(join(p, ".claude")).includes(s), false);
});
