import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { allBytes, rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";
import { secretForms } from "./helpers/fake-secrets.ts";

const OWN = "mcp__plugin_never-say-it-twice_memory__";
const NO_TEST = 'Error: no test specified. Use "npm run test:unit"';

function session(id = "s1") {
  const p = tempProject();
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const base = { session_id: id, cwd: p };
  const hook = (event: string, payload: Record<string, unknown>, extra: Record<string, string> = {}) =>
    runHook(event, { ...base, ...payload }, p, { CLAUDE_PLUGIN_DATA: data, ...extra });
  const pre = (command: string) => hook("pre-tool-use", { tool_name: "Bash", tool_input: { command } });
  /** A Bash call that fails the PostToolUseFailure way. */
  const fail = (command: string, error = NO_TEST) => {
    pre(command);
    return hook("post-tool-use-failure", { tool_name: "Bash", tool_input: { command }, error: `Exit code 1\n${error}`, is_interrupt: false });
  };
  /** A Bash call that works. */
  const ok = (command: string, response: unknown = { stdout: "fine", stderr: "", interrupted: false }) => {
    pre(command);
    return hook("post-tool-use", { tool_name: "Bash", tool_input: { command }, tool_response: response });
  };
  const ctx = (r: { json: any }) => r.json?.hookSpecificOutput?.additionalContext as string | undefined;
  return { p, data, hook, pre, fail, ok, ctx };
}

test("fail, then a different command in the family works: Claude is asked to save a lesson with a regex", () => {
  const { fail, ok, ctx } = session();
  assert.equal(fail("npm test").stdout, "", "first failure: quiet");
  const out = ctx(ok("npm run test:unit"))!;
  assert.match(out, /earlier `npm test` failed/);
  assert.match(out, /no test specified/);
  assert.match(out, /`npm run test:unit` worked/);
  assert.match(out, /source "failure"/);
  const regex = JSON.parse(/commands (\[".*"\])/.exec(out)![1]!)[0] as string;
  assert.ok(new RegExp(regex).test("npm test"));
  assert.ok(!new RegExp(regex).test("npm run test:unit"));
  assert.equal(ok("npm run lint").stdout, "", "suggested only once");
});

test("PostToolUse shapes for a failing Bash call: Exit code text, exit code field, string response", () => {
  for (const response of [
    `Exit code 2\n${NO_TEST}`,
    { stdout: "", stderr: NO_TEST, exitCode: 2, interrupted: false },
    { stdout: "", stderr: NO_TEST, exit_code: 2 },
    { content: [{ type: "text", text: `Exit code 2\n${NO_TEST}` }] },
  ]) {
    const { pre, hook, ok, ctx } = session();
    pre("npm test");
    const r = hook("post-tool-use", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: response });
    assert.equal(r.stdout, "", JSON.stringify(response));
    assert.match(ctx(ok("npm run test:unit"))!, /earlier `npm test` failed/, JSON.stringify(response));
  }
});

test("no suggestion: same command after an edit, typo, transient, too far apart, other family, interrupt", () => {
  let s = session();
  s.fail("npm test");
  assert.equal(s.ok("npm test").stdout, "", "same command works: the code was fixed");
  assert.equal(s.ok("npm run lint").stdout, "", "and the failure is closed");

  s = session();
  s.fail("gti status", "gti: command not found");
  assert.equal(s.ok("git status").stdout, "");

  s = session();
  s.fail("npm install", "npm ERR! code ETIMEDOUT");
  assert.equal(s.ok("pnpm install").stdout, "");

  s = session();
  s.fail("npm test");
  for (let i = 0; i < 10; i++) s.pre("echo hi");
  assert.equal(s.ok("npm run test:unit").stdout, "", "more than 10 calls later");

  s = session();
  s.fail("npm test");
  assert.equal(s.ok("make build").stdout, "", "another family");

  s = session();
  s.pre("npm test");
  s.hook("post-tool-use-failure", { tool_name: "Bash", tool_input: { command: "npm test" }, error: "interrupted", is_interrupt: true });
  s.pre("npm test");
  s.hook("post-tool-use", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: { stderr: "x", exitCode: 130 } });
  assert.equal(s.ok("npm run test:unit").stdout, "", "interrupted and signal exits are not failures");

  s = session();
  s.fail("grep foo file", "");
  s.fail("ls nope", "ls: cannot access 'nope'");
  assert.equal(s.ok("npm run test:unit").stdout, "", "inspection commands are ignored");
});

test("repeat failures: quiet at 1, noted once at 2 (even across sessions), a matching lesson reminds instead", () => {
  const a = session("one");
  assert.equal(a.fail("npm test").stdout, "");
  // A second session in the same project hits the same failure.
  const second = (id: string) => ({
    fail: (command: string) => runHook("post-tool-use-failure", { session_id: id, cwd: a.p, tool_name: "Bash", tool_input: { command }, error: `Exit code 1\n${NO_TEST}` }, a.p, { CLAUDE_PLUGIN_DATA: a.data }),
  });
  const b = second("two");
  const note = (b.fail("npm test").json as any).hookSpecificOutput.additionalContext as string;
  assert.match(note, /has failed 2 times in this project with the same error/);
  assert.equal(b.fail("npm test").stdout, "", "once per context");

  mutate(a.p, (rules) => ({ rules: [...rules, rule({ id: "r_les", kind: "lesson", text: "Run tests with npm run test:unit", scope: { commands: ["(?<![\\w-])npm\\s+test(?=\\s|$)"] } })], value: 0 }));
  assert.match(a.ctx(a.fail("npm test"))!, /a saved lesson applies here: Run tests with npm run test:unit/);
});

test("remember with source failure: who failure, lesson by default, linked to the log, stops the repeat note", () => {
  const { p, fail, ctx } = session();
  fail("npm test");
  const r = runTool(
    TOOLS.find((t) => t.name === "remember")!,
    { text: "Run tests with `npm run test:unit`; `npm test` fails here", why: "no test specified", source: "failure", failure_command: "npm test", commands: ["(?<![\\w-])npm\\s+test(?=\\s|$)"] },
    p,
  );
  assert.ok(!r.isError, r.content[0]!.text);
  const [saved] = load(p).rules;
  assert.equal(saved!.who, "failure");
  assert.equal(saved!.kind, "lesson");
  const log = JSON.parse(readFileSync(join(memoryPaths(p).state, "failures.json"), "utf8"));
  assert.equal(Object.values<any>(log)[0].lessonId, saved!.id);
  // The lesson now answers a repeat: a reminder, not "failed 2 times".
  assert.match(ctx(fail("npm test"))!, /saved lesson applies/);
});

test("PostToolUse: a failure-sourced remember is announced as learned from a failure", () => {
  const { hook } = session();
  const r = hook("post-tool-use", {
    tool_name: `${OWN}remember`,
    tool_input: { source: "failure" },
    tool_response: { content: [{ type: "text", text: "remembered [r_abcdefgh] Run X · commands /x/\nNo reason recorded." }] },
  });
  assert.equal(r.json.systemMessage, "📌 remembered: Run X · commands /x/ (no reason given; reply with one to add it) (learned from a failure)");
});

test("a lesson about a command is shown every time that command is about to run", () => {
  const { p, pre, ctx } = session();
  mutate(p, (rules) => ({ rules: [...rules, rule({ kind: "lesson", text: "Run tests with npm run test:unit", scope: { commands: ["(?<![\\w-])npm\\s+test(?=\\s|$)"] } })], value: 0 }));
  for (let i = 0; i < 3; i++) assert.match(ctx(pre("npm test"))!, /npm run test:unit/, `showing ${i + 1}`);
  mutate(p, (rules) => ({ rules: [...rules, rule({ kind: "decision", text: "Use pnpm", scope: { commands: ["\\bpnpm\\b"] } })], value: 0 }));
  assert.match(ctx(pre("pnpm i"))!, /Use pnpm/);
  assert.equal(pre("pnpm i").stdout, "", "other rules still show once");
});

test("secrets in commands and errors reach neither the failure log, the session file, nor Claude", () => {
  const { p, data, fail, ok } = session();
  const forms = secretForms().filter((f) => /curl -u|DB_PASS=|--password=|Authorization|mysql -p|sshpass/.test(f.form));
  assert.ok(forms.length >= 4);
  const outputs: string[] = [];
  for (const f of forms) {
    outputs.push(fail(f.form, `Error: denied for ${f.form}`).stdout);
    outputs.push(fail(f.form, `Error: denied for ${f.form}`).stdout);
    outputs.push(ok(`${f.form} --retry`).stdout);
  }
  for (const f of forms) {
    assert.ok(!allBytes(memoryPaths(p).dir).includes(f.value), `${f.form} in project memory`);
    assert.ok(!allBytes(data).includes(f.value), `${f.form} in session state`);
    for (const o of outputs) assert.ok(!o.includes(f.value), `${f.form} in hook output`);
  }
});
