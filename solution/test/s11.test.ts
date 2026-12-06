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
