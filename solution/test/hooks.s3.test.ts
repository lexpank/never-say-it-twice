import { tmpDir } from "./helpers/tmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { load, mutate } from "../src/store/store.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { allBytes, rule, tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";
import { fakeSecrets, secretForms } from "./helpers/fake-secrets.ts";

const OWN = "mcp__plugin_never-say-it-twice_memory__";
const NO_TEST = 'Error: no test specified. Use "npm run test:unit"';

function session(id = "s1") {
  const p = tempProject();
  const data = tmpDir("nsit-data-");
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
  const regex = JSON.parse(/commands (\[".*?"\]), /.exec(out)![1]!)[0] as string;
  assert.ok(new RegExp(regex).test("npm test"));
  assert.ok(!new RegExp(regex).test("npm run test:unit"));
  assert.equal(ok("npm run lint").stdout, "", "suggested only once");
});

test("PostToolUse shapes for a failing Bash call: Exit code text, string response; a clean response is a success", () => {
  for (const response of [`Exit code 2\n${NO_TEST}`, { content: [{ type: "text", text: `Exit code 2\n${NO_TEST}` }] }]) {
    const { pre, hook, ok, ctx } = session();
    pre("npm test");
    const r = hook("post-tool-use", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: response });
    assert.equal(r.stdout, "", JSON.stringify(response));
    assert.match(ctx(ok("npm run test:unit"))!, /earlier `npm test` failed/, JSON.stringify(response));
  }
});

test("hookEventName in the output is the event that fired", () => {
  const { fail, ok } = session();
  fail("npm test");
  assert.equal(fail("npm test").json.hookSpecificOutput.hookEventName, "PostToolUseFailure", "repeat note");
  assert.equal(ok("npm run test:unit").json.hookSpecificOutput.hookEventName, "PostToolUse", "pairing hint");
  const s = session();
  s.fail("npm test");
  runTool(TOOLS.find((t) => t.name === "remember")!, { text: "Run `npm run test:unit`", source: "failure", failure_command: "npm test", commands: ["npm\\s+test"] }, s.p);
  const r = s.fail("npm test");
  assert.match(s.ctx(r)!, /saved lesson applies/);
  assert.equal(r.json.hookSpecificOutput.hookEventName, "PostToolUseFailure", "lesson reminder");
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
  s.hook("post-tool-use", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: "Exit code 130\nx" });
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

  const lesson = { text: "Run tests with npm run test:unit", commands: ["(?<![\\w-])npm\\s+test(?:\\s|$)"] };
  mutate(a.p, (rules) => ({ rules: [...rules, rule({ id: "r_les", kind: "lesson", ...lesson, scope: { commands: lesson.commands } })], value: 0 }));
  assert.doesNotMatch(a.ctx(a.fail("npm test")) ?? "", /saved lesson/, "a lesson the failure is not linked to does not remind");
  runTool(TOOLS.find((t) => t.name === "remember")!, { ...lesson, source: "failure", failure_command: "npm test" }, a.p);
  assert.match(a.ctx(a.fail("npm test"))!, /a saved lesson applies here: Run tests with npm run test:unit/);
});

test("remember with source failure: who failure, lesson by default, linked to the log, stops the repeat note", () => {
  const { p, fail, ctx } = session();
  fail("npm test");
  const r = runTool(
    TOOLS.find((t) => t.name === "remember")!,
    { text: "Run tests with `npm run test:unit`; `npm test` fails here", why: "no test specified", source: "failure", failure_command: "npm test", commands: ["(?<![\\w-])npm\\s+test(?:\\s|$)"] },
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
  mutate(p, (rules) => ({ rules: [...rules, rule({ kind: "lesson", text: "Run tests with npm run test:unit", scope: { commands: ["(?<![\\w-])npm\\s+test(?:\\s|$)"] } })], value: 0 }));
  for (let i = 0; i < 3; i++) assert.match(ctx(pre("npm test"))!, /npm run test:unit/, `showing ${i + 1}`);
  mutate(p, (rules) => ({ rules: [...rules, rule({ kind: "decision", text: "Use pnpm", scope: { commands: ["\\bpnpm\\b"] } })], value: 0 }));
  assert.match(ctx(pre("pnpm i"))!, /Use pnpm/);
  assert.equal(pre("pnpm i").stdout, "", "other rules still show once");
});

test("secrets in commands and errors reach neither the failure log, the session file, nor Claude", () => {
  const { p, data, fail, ok } = session();
  const forms = secretForms().filter((f) => /curl -u|DB_PASS=|--password=|Authorization|mysql -p|sshpass|^Bearer /.test(f.form));
  for (const f of fakeSecrets()) forms.push({ form: `curl -H "Authorization: Bearer ${f.value}" https://api.example.com`, value: f.value });
  assert.ok(forms.length >= 17);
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

const TEST_FAIL = "FAIL src/a.test.ts\n  ● adds\n    expect(received).toBe(expected)";

test("no false suggestions: a code bug, then another way of running or looking at things", () => {
  const cases: [string, string, string][] = [
    ["npm test", TEST_FAIL, "npx vitest run src/a.test.ts"],
    ["pytest", "FAILED tests/test_a.py::test_add - assert 1 == 2", "pytest tests/test_a.py -k test_add"],
    ["npm test", "FAIL src/a.test.ts", "npm test 2>&1 | tail -40"],
    ["npm run build", "src/a.ts(3,1): error TS2322: Type 'string' is not assignable", "npm run typecheck"],
    ["git push", "! [rejected] main -> main (fetch first)\nerror: failed to push some refs", "git pull --rebase"],
    ["git commit -m 'x'", "husky - pre-commit hook exited with code 1 (error)", "git status"],
    ["npm test", NO_TEST, "node -v"],
    ["cargo test", "test result: FAILED. 1 passed; 1 failed", "cargo test -p core"],
    ["npm install && npm run build && npm test", "npm ERR! code ERESOLVE", "npm install --legacy-peer-deps && npm run build && npm test"],
  ];
  for (const [bad, err, good] of cases) {
    const s = session();
    s.fail(bad, err);
    assert.equal(s.ok(good).stdout, "", `${bad} then ${good}`);
  }
});

test("right suggestions, and the suggested regex never matches the working command", () => {
  const cases: [string, string, string, boolean][] = [
    // failed, error, worked, whether a regex is suggested
    ["pytest", "E   ModuleNotFoundError: No module named 'app'", "python -m pytest", true],
    ["make build", "Error: DATABASE_URL is not set", "DATABASE_URL=postgres://localhost/dev make build", false],
    ["make", "make: *** No targets specified and no makefile found.  Stop.", "make -C sub", true],
    ["make", "make: *** No targets specified and no makefile found.  Stop.", "cd sub && make", false],
    ["tsc --noEmit", "bash: tsc: command not found", "npx tsc --noEmit", true],
    ["python script.py", "bash: python: command not found", "python3 script.py", true],
    ["docker-compose up -d", "bash: docker-compose: command not found", "docker compose up -d", true],
  ];
  for (const [bad, err, good, hasRegex] of cases) {
    const s = session();
    s.fail(bad, err);
    const out = s.ctx(s.ok(good))!;
    assert.match(out, /earlier `/, `${bad} then ${good}`);
    const m = /commands (\[".*?"\]), text/.exec(out);
    assert.equal(!!m, hasRegex, `${bad} then ${good}: ${out}`);
    if (m) {
      const re = new RegExp(JSON.parse(m[1]!)[0]);
      assert.ok(re.test(bad) && !re.test(good), `${bad} then ${good}: ${re}`);
    }
  }
});

test("another failure in between, other families or other commands", () => {
  let s = session();
  s.fail("npm test", 'npm ERR! Missing script: "test"');
  s.fail("git stash pop", "error: Your local changes would be overwritten by merge");
  assert.match(s.ctx(s.ok("npm run test:unit"))!, /earlier `npm test` failed/, "the other family's failure does not hide the pair");

  s = session();
  s.fail("npm test", 'npm ERR! Missing script: "test"');
  s.fail("npm run tests", 'npm ERR! Missing script: "tests"');
  assert.equal(s.ok("npm run test:unit").stdout, "", "two different commands failed: which one this answers is a guess");
  assert.equal(s.ok("npm run test:unit -- --reporter dot").stdout, "", "and they are closed");
});

test("only Bash calls count towards the 10-call window; the suggestion adds the package.json script as an anchor", () => {
  const s = session();
  s.fail("npm test", 'npm ERR! Missing script: "test"');
  for (let i = 0; i < 12; i++) s.hook("pre-tool-use", { tool_name: "Read", tool_input: { file_path: `${s.p}/src/f${i}.ts` } });
  const out = s.ctx(s.ok("npm run test:unit"))!;
  assert.match(out, /earlier `npm test` failed/);
  assert.match(out, /anchors \["package.json#scripts.test:unit"\]/);
  // and `remember` takes the anchors, as long as the script exists
  writeFileSync(join(s.p, "package.json"), JSON.stringify({ scripts: { "test:unit": "x" } }));
  const r = runTool(TOOLS.find((t) => t.name === "remember")!, { text: "Run `npm run test:unit`", anchors: ["package.json#scripts.test:unit"] }, s.p);
  assert.ok(!r.isError, r.content[0]!.text);
  assert.deepEqual(load(s.p).rules[0]!.anchors, ["package.json#scripts.test:unit"]);
});

test("the repeat note needs the same failure: another script or another error is another failure", () => {
  const s = session();
  s.fail("npm run lint", "Error: 3 problems");
  assert.equal(s.fail("npm run build", "Error: 3 problems").stdout, "");
  s.fail("npx jest", "FAIL src/cart.test.ts\n  ● adds items\n    expect(received).toBe(expected)");
  assert.equal(s.fail("npx jest", "FAIL src/auth.test.ts\n  ● logs in\n    TypeError: x is not a function").stdout, "");
  assert.match(s.ctx(s.fail("npm run lint", "Error: 9 problems"))!, /failed 2 times/);
});

test("a lesson links to the failure of its failure_command, not to every failure its regex matches", () => {
  const { p, fail } = session();
  fail("npm test", 'npm ERR! Missing script: "test"');
  fail("npm test", "FAIL src/a.test.ts\n  ● x\n    expect(received).toBe(expected)");
  runTool(TOOLS.find((t) => t.name === "remember")!, { text: "Run `npm run test:unit`", source: "failure", failure_command: "npm test", commands: ["npm\\s+test"] }, p);
  const log = JSON.parse(readFileSync(join(memoryPaths(p).state, "failures.json"), "utf8"));
  assert.equal(Object.values<any>(log).filter((e) => e.lessonId).length, 1);
});

test("S3.2: a piped how-to failure is learned, and a piped command is a working form for it", () => {
  const { ok, ctx } = session();
  const cmd = "npm test 2>&1 | tail -50";
  const msg = "Error: no test specified. This project runs tests with: npm run test:unit";
  const r = (stdout: string) => ({ stdout, stderr: "", interrupted: false });
  assert.equal(ok(cmd, r(`> live-s3@1.0.0 test\n> echo '${msg}' >&2 && exit 1\n\n${msg}`)).stdout, "", "recorded quietly");
  assert.equal(ok("cat package.json").stdout, "");
  const out = ctx(ok("npm run test:unit 2>&1 | tail -20", r("> live-s3@1.0.0 test:unit\n> node -e ...\n\n3 tests passed")))!;
  assert.match(out, /earlier `npm test 2>&1 \| tail -50` failed/);
  assert.match(out, /no test specified/);
  const regex = JSON.parse(/commands (\[".*?"\]), /.exec(out)![1]!)[0] as string;
  for (const c of [cmd, "npm test"]) assert.ok(new RegExp(regex).test(c), c);
  assert.ok(!new RegExp(regex).test("npm run test:unit"));
});

test("S3.2: a piped test failure is no how-to failure, and a piped rerun of a code bug stays quiet", () => {
  const s = session();
  s.fail("npm test", TEST_FAIL);
  assert.equal(s.ok("npm test 2>&1 | tail -40").stdout, "");
  const t = session();
  t.ok("npm test 2>&1 | tail -40", { stdout: TEST_FAIL, stderr: "", interrupted: false });
  assert.equal(t.ok("npm run test:unit 2>&1 | tail -20").stdout, "", "nothing was recorded");
});

test("S9 T8 the same failure in 3 sessions with no working form gets the save-a-lesson hint, once per session", () => {
  const s = session("a1");
  const failIn = (sid: string) => {
    const payload = { session_id: sid, tool_name: "Bash", tool_input: { command: "npm test" }, error: `Exit code 1\n${NO_TEST}`, is_interrupt: false };
    s.hook("pre-tool-use", { session_id: sid, tool_name: "Bash", tool_input: { command: "npm test" } });
    return s.ctx(s.hook("post-tool-use-failure", payload));
  };
  assert.equal(failIn("a1"), undefined, "first failure: quiet");
  assert.match(failIn("a2")!, /failed 2 times/);
  const third = failIn("a3")!;
  assert.match(third, /failed 3 times.*save it with remember/s);
  assert.equal(failIn("a3"), undefined, "once per session");
});

test("demo sweep: a usage error is a how-to error, so one failure plus the fix asks for a lesson", () => {
  const { fail, ok, ctx } = session();
  fail("tools/build-assets", "gen: no target configured (pass --target=web or --target=api)");
  const out = ctx(ok("tools/build-assets --target=web"))!;
  assert.match(out, /earlier `tools\/build-assets` failed/);
  assert.match(out, /`tools\/build-assets --target=web` worked/);
});

test("demo sweep: `cmd; echo \"exit: $?\"` hides the failure from Claude Code; the echoed status still counts", () => {
  const { ok, ctx, data } = session();
  const wrapped = (c: string, out: string) => ok(`${c}; echo "exit: $?"`, { stdout: out, stderr: "", interrupted: false });
  assert.equal(wrapped("npm test", `${NO_TEST}\nexit: 1`).stdout, "", "first failure: quiet");
  const out = ctx(wrapped("npm run test:unit", "pass 3\nexit: 0"))!;
  assert.match(out, /earlier `npm test` failed \("Error: no test specified/, "recorded without the echo suffix, with the real error");
  assert.match(out, /`npm run test:unit` worked/);
  assert.doesNotMatch(out, /\$\?/);
  void data;
});

test("demo sweep: the lesson names the tool, not the cd/ls steps before it", () => {
  const { p, fail, ok, ctx } = session();
  fail(`cd "${p}" && ls tools && file tools/build-assets && ./tools/build-assets`, "gen: no target configured (pass --target=web)");
  const out = ctx(ok(`cd "${p}" && ./tools/build-assets --target=web; echo "exit=$?"`, { stdout: "generated\nexit=0", stderr: "", interrupted: false }))!;
  assert.match(out, /earlier `\.\/tools\/build-assets` failed/);
  assert.match(out, /`\.\/tools\/build-assets --target=web` worked/);
  assert.doesNotMatch(out, /cd "|ls tools/);
});
