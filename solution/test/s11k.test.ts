import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
