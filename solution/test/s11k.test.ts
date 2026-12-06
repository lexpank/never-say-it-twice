import { tmpDir } from "./helpers/tmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mdRules } from "../src/enforce/mdrules.ts";
import { hits } from "../src/enforce/match.ts";
import { tempProject } from "./helpers/project.ts";

const derive = (line: string) => {
  const root = tempProject();
  writeFileSync(join(root, "CLAUDE.md"), `- ${line}\n`);
  return mdRules(root, []);
};
const bash = (line: string, command: string) => derive(line).some((r) => hits(r, { tool: "Bash", command, root: "/x" }));

test("S11.1 K1 git add/commit targets count only for vcs rules", () => {
  const edit = "Do not modify package-lock.json by hand";
  assert.ok(!bash(edit, "git add package-lock.json"));
  assert.ok(!bash(edit, "git commit package-lock.json"));
  assert.ok(bash(edit, "rm package-lock.json"));
  assert.ok(bash("Never commit .env files", "git add .env"));
});

test("S11.1 K11 the value of git commit -m/-F is not a file", () => {
  const env = "Never commit .env files";
  assert.ok(!bash(env, "git commit -m .env"));
  assert.ok(!bash(env, "git commit --message .env"));
  assert.ok(!bash(env, "git commit -F .env"));
  assert.ok(bash(env, "git commit -m x .env"));
});

test("S11.1 K2 the .env template spares example files; a without-clause makes no rule", () => {
  const env = "Never commit .env files";
  for (const c of ["git add .env.example", "git add .env.sample", "git add .env.template", "git add .env.dist"]) assert.ok(!bash(env, c), c);
  assert.ok(bash(env, "git add .env.production"));
  assert.equal(derive("never commit .env.example changes without updating docs").length, 0);
});

test("S11.1 K3 the sudo template needs a ban on sudo itself", () => {
  for (const l of ["Do not run npm with sudo", "You don't need sudo for npm", "No sudo needed for docker"]) assert.ok(!bash(l, "sudo ls"), l);
  assert.ok(bash("Never run sudo", "sudo ls"));
  assert.ok(bash("No sudo", "sudo ls"));
});

test("S11.1 K4 force push to main is one combined form; a qualifier makes no template", () => {
  const l = "Never force push to main";
  assert.ok(!bash(l, "git push -f origin feature"));
  assert.ok(!bash(l, "git push origin main"));
  assert.ok(bash(l, "git push -f origin main"));
  assert.ok(bash(l, "git push origin main --force"));
  assert.ok(bash(l, "git push --force-with-lease origin HEAD:master"));
  assert.ok(!bash("Don't force push shared branches", "git push --force-with-lease origin mine"));
  assert.ok(!bash("Don't force push", "git push --force-if-includes origin x"));
  assert.ok(bash("Don't force push", "git push --force origin x"));
});

test("S11.1 K5 push-to-main needs main as a whole word", () => {
  const l = "Never push directly to main";
  assert.ok(!bash(l, "git push -u origin main-hotfix"));
  assert.ok(!bash(l, "git push origin main:feature"));
  assert.ok(bash(l, "git push origin main"));
  assert.ok(bash(l, "git push origin HEAD:main"));
});

test("S11.1 K6 a template is skipped when the clause is inverted", () => {
  const l = "Never push to main without a review";
  assert.equal(derive(l).length, 0);
  assert.ok(!bash(l, "git push origin main"));
});

test("S11.1 K7 a flag after the subcommand ends the rule: no wider rule", () => {
  assert.ok(!bash("Don't use npm install -g", "npm install"));
  assert.ok(!bash("Never run npm audit fix --force", "npm audit fix"));
  assert.ok(bash("Don't run jest with --watch", "jest"));
  assert.ok(bash("Don't use npm install", "npm install"));
});

test("S11.1 K8 a backticked form ends at a word boundary", () => {
  assert.ok(bash("Never run `npm i`", "npm i"));
  assert.ok(!bash("Never run `npm i`", "npm init"));
  assert.ok(bash("Never run `rm -rf /`", "rm -rf /"));
  assert.ok(!bash("Never run `rm -rf /`", "rm -rf /tmp/x"));
  assert.ok(bash("Never run `rm -rf /tmp`", "rm -rf /tmp"));
});

test("S11.1 K12 only .sh/.bash bare names are commands", () => {
  assert.ok(!bash("Don't import from `utils.js`", "node utils.js"));
  assert.equal(derive("Don't import from `utils.js`").length, 0);
  assert.ok(bash("Never run `deploy.sh`", "deploy.sh"));
});

test("S11.1 K9 a question exempts only the next user turn; a ? in a URL is no question", async () => {
  const { askedQuestion } = await import("../src/hooks/prompt.ts");
  const dir = tmpDir("nsit-tr-");
  const a = (t: unknown) => JSON.stringify({ type: "assistant", message: { content: t } });
  const u = (t: unknown) => JSON.stringify({ type: "user", message: { content: t } });
  const file = (name: string, ...lines: string[]) => {
    const f = join(dir, name);
    writeFileSync(f, lines.join("\n"));
    return f;
  };
  const q = a([{ type: "text", text: "Run it anyway?" }]);
  const tool = a([{ type: "tool_use", name: "Bash" }]);
  assert.equal(askedQuestion(file("old", q, u("do something else"), tool)), false);
  assert.equal(askedQuestion(file("old2", q, u([{ type: "text", text: "no" }]), tool)), false);
  assert.equal(askedQuestion(file("res", q, tool, u([{ type: "tool_result", content: "ok" }]))), true);
  assert.equal(askedQuestion(file("url", a([{ type: "text", text: "See https://example.com/a?" }]))), false);
  assert.equal(askedQuestion(file("url2", a([{ type: "text", text: "Docs: https://example.com/a?x=1 Run it?" }]))), true);
});

test("S11.2 K14 the current prompt already in the transcript doesn't hide the question", async () => {
  const { askedQuestion } = await import("../src/hooks/prompt.ts");
  const dir = tmpDir("nsit-tr-");
  const a = (t: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: t }] } });
  const u = (t: string) => JSON.stringify({ type: "user", message: { content: t } });
  const file = (name: string, ...lines: string[]) => {
    const f = join(dir, name);
    writeFileSync(f, lines.join("\n"));
    return f;
  };
  assert.equal(askedQuestion(file("with", a("Run it?"), u("yes")), "yes"), true);
  assert.equal(askedQuestion(file("without", a("Run it?")), "yes"), true);
  assert.equal(askedQuestion(file("older", a("Run it?"), u("other"), u("yes")), "yes"), false);
});

test("S11.1 K10 the scan cache key carries the plugin version", async () => {
  const { readCache } = await import("../src/curate/claudemd.ts");
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../.claude-plugin/plugin.json"), "utf8"));
  process.env.CLAUDE_PLUGIN_DATA = tmpDir("nsit-data-");
  const root = tempProject();
  writeFileSync(join(root, "CLAUDE.md"), "- Never use npm; use pnpm.\n");
  mdRules(root, []);
  assert.ok(readCache(root).key?.split("|")[0]?.includes(version));
  delete process.env.CLAUDE_PLUGIN_DATA;
});
