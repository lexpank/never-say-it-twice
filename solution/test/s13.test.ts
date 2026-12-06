import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mutate } from "../src/store/store.ts";
import { readStats } from "../src/state/stats.ts";
import { rule } from "./helpers/project.ts";
import { session } from "./helpers/session.ts";

const claudeMd = (root: string, ...lines: string[]) => writeFileSync(join(root, "CLAUDE.md"), lines.map((l) => `- ${l}\n`).join(""));
const saves = (root: string, id: string) => readStats(root)[id]?.saves ?? [];
const only = (root: string) => Object.entries(readStats(root)).filter(([, x]) => x.saves?.length);

test("S13 T1 saves: the recommended form counts once per turn; the 🛡 line only the first time per session", () => {
  const { root, turn, cmd } = session();
  claudeMd(root, "Use pnpm, never npm");
  turn();
  const a = cmd("pnpm install");
  assert.match(a.post!.json.systemMessage, /^🛡 rule kept: Use pnpm, never npm \(used the recommended tool\)$/);
  assert.equal(cmd("pnpm test").post!.json, null, "once per turn");
  assert.equal(only(root).length, 1);
  assert.equal(only(root)[0]![1].savesTotal, 1);
  turn();
  assert.equal(cmd("pnpm test").post!.json, null, "counted, but no second line this session");
  assert.equal(only(root)[0]![1].savesTotal, 2);
  assert.equal(only(root)[0]![1].saves![0]!.how, "recommended");
});

test("S13 T1 saves: not for the wrong program, a broken rule, or a rule the context has not seen", () => {
  const { root, turn, cmd } = session();
  claudeMd(root, "Use pnpm, never npm");
  turn();
  assert.equal(cmd("yarn install").post!.json, null);
  assert.equal(cmd("echo pnpm").post!.json, null);
  assert.equal(only(root).length, 0);
  // a stored rule is not seen until shown: a subagent never saw it
  const s = session();
  mutate(s.root, (rules) => ({ rules: [...rules, rule({ id: "r_p", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] } })], value: 0 }));
  s.turn();
  assert.equal(s.cmd("pnpm install", { agent_id: "sub1" }).post!.json, null);
  assert.equal(only(s.root).length, 0);
  assert.equal(s.cmd("pnpm install").post!.json, null, "not shown yet either (pnpm is not its trigger)");
});

test("S13 T1 saves: turned away by a deny, when the next call avoids the rule", () => {
  const { root, turn, cmd } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_p", text: "Use pnpm, not npm", scope: { commands: ["\\bnpm\\b"] }, enforce: { mode: "block" } })], value: 0 }));
  turn();
  const d = cmd("npm install");
  assert.equal(d.pre.json.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(saves(root, "r_p").length, 0);
  const ok = cmd("pnpm install");
  assert.match(ok.post!.json.systemMessage, /🛡 rule kept: Use pnpm, not npm \(turned away by a block\)/);
  assert.deepEqual(saves(root, "r_p").map((x) => x.how), ["deny"]);
  // denied again: no save
  turn();
  cmd("npm i");
  cmd("npm i");
  assert.equal(saves(root, "r_p").length, 1);
});

test("S13 T1 saves: reminded on a Read and no edit hit the rule: counted at the next prompt", () => {
  const { root, run, turn, act } = session();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_g", text: "Never edit src/gen/", kind: "constraint", scope: { paths: ["src/gen/**"] } })], value: 0 }));
  mkdirSync(join(root, "src/gen"), { recursive: true });
  turn();
  const r = act("Read", { file_path: join(root, "src/gen/a.ts") });
  assert.match(r.pre.json.hookSpecificOutput.additionalContext, /Never edit src\/gen/);
  const next = run("user-prompt-submit", { prompt: "thanks, next" });
  assert.match(next.json.systemMessage, /🛡 rule kept: Never edit src\/gen\/ \(reminded, left it alone\)/);
  assert.equal(saves(root, "r_g")[0]!.how, "reminded");
  // an edit that hits the rule cancels it
  act("Read", { file_path: join(root, "src/gen/a.ts") });
  act("Edit", { file_path: join(root, "src/gen/a.ts"), old_string: "a", new_string: "b" });
  run("user-prompt-submit", { prompt: "ok" });
  assert.equal(saves(root, "r_g").length, 1);
});

test("S13 T1 session start: one line on what the rules did since last time", () => {
  const { root, run, turn, cmd } = session();
  claudeMd(root, "Use pnpm, never npm");
  turn();
  cmd("pnpm install");
  const first = run("session-start", { source: "startup" });
  assert.match(first.json.systemMessage, /🛡 last session: 1 save$/);
  assert.equal(run("session-start", { source: "startup" }).json?.systemMessage, undefined, "told once");
});
