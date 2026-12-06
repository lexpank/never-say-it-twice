import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mdRules } from "../src/enforce/mdrules.ts";
import { hits } from "../src/enforce/match.ts";
import { tempProject } from "./helpers/project.ts";

const derive = (line: string) => {
  const root = tempProject();
  writeFileSync(join(root, "CLAUDE.md"), `- ${line}\n`);
  return mdRules(root, []);
};
const scope = (line: string) => derive(line).map((r) => r.scope);
const bash = (line: string, command: string) => derive(line).some((r) => hits(r, { tool: "Bash", command, root: "/x" }));
const nre = (w: string) => `(?<![\\w-])${w}(?![\\w-])`;

test("S11 U1 a clause ends at a dash, a colon or a bracket", () => {
  assert.deepEqual(scope("Don't use yarn — we use pnpm"), [{ commands: [nre("yarn")] }]);
  assert.deepEqual(scope("Never use npm - we use pnpm"), [{ commands: [nre("npm")] }]);
  assert.deepEqual(scope("Avoid npm: use pnpm"), [{ commands: [nre("npm")] }]);
  assert.deepEqual(scope("Never `./deploy.sh` (it skips migrations)"), [{ commands: ["\\./deploy\\.sh"] }]);
});

test("S11 U2 a program word keeps its subcommand", () => {
  const line = "Don't use npm run build, use make build";
  assert.deepEqual(scope(line), [{ commands: ["(?<![\\w-])npm\\s+run\\s+build(?![\\w-])"] }]);
  assert.ok(bash(line, "npm run build"));
  assert.ok(!bash(line, "npm install"));
  assert.deepEqual(scope("Never npm install in packages/"), [{ commands: ["(?<![\\w-])npm\\s+install(?![\\w-])"] }]);
  assert.deepEqual(scope("Never use npm"), [{ commands: [nre("npm")] }]);
  assert.deepEqual(scope("Don't run jest with --watch"), [{ commands: [nre("jest")] }]);
});

test("S11 U3 a backticked span is a command, a path or nothing", () => {
  assert.deepEqual(scope("Never use `any` in TypeScript"), []);
  assert.deepEqual(scope("Do not import from `src/internal`"), []);
  const line = "Never commit `.env` files";
  assert.deepEqual(scope(line), [{ paths: [".env"] }]);
  assert.ok(bash(line, "git add .env"));
  assert.ok(bash(line, "git commit .env -m x"));
  assert.ok(!bash(line, "cat .env"));
  // committing is not editing: the Edit tool may still touch the file
  const [r] = derive(line);
  assert.ok(!hits(r!, { tool: "Edit", path: ".env" }));
  const [e] = derive("Don't edit `config/prod.yaml`");
  assert.deepEqual(e!.scope, { paths: ["config/prod.yaml"] });
  assert.ok(hits(e!, { tool: "Edit", path: "config/prod.yaml" }));
  assert.deepEqual(scope("Never run `rm -rf`"), [{ commands: ["rm -rf"] }]);
});
