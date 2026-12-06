import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanText, logFiles, readLog, recordFailure, tidy, updateLog, type FailureLog } from "../src/learn/failure.ts";
import { shareFailures } from "../src/config.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { allBytes, tempProject } from "./helpers/project.ts";

function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}
const clean = { NSIT_SHARE_FAILURES: undefined, CLAUDE_PLUGIN_OPTION_SHARE_FAILURES: undefined };

test("the same failure in two sessions counts twice under one signature, in the ignored state/ file", () => {
  const root = tempProject();
  withEnv(clean, () => {
    assert.equal(recordFailure(root, "f_a", "npm test", "Error: no test specified"), 1);
    assert.equal(recordFailure(root, "f_a", "npm test", "Error: no test specified"), 2);
    assert.equal(readLog(root).f_a!.count, 2);
    assert.ok(existsSync(logFiles(root).local));
    assert.equal(existsSync(logFiles(root).shared), false);
    assert.match(readFileSync(memoryPaths(root).gitignore, "utf8"), /^state\/$/m);
  });
});

test("share setting: env > project config > plugin option > false; flipping it moves the log without loss", () => {
  const root = tempProject();
  withEnv(clean, () => {
    assert.equal(shareFailures(root), false);
    withEnv({ CLAUDE_PLUGIN_OPTION_SHARE_FAILURES: "true" }, () => assert.equal(shareFailures(root), true));
    mkdirSync(memoryPaths(root).dir, { recursive: true });
    writeFileSync(join(memoryPaths(root).dir, "config.json"), JSON.stringify({ shareFailures: true }));
    assert.equal(shareFailures(root), true);
    withEnv({ NSIT_SHARE_FAILURES: "0" }, () => assert.equal(shareFailures(root), false));
    writeFileSync(join(memoryPaths(root).dir, "config.json"), "{}");

    recordFailure(root, "f_a", "npm test", "boom"); // per machine
    withEnv({ NSIT_SHARE_FAILURES: "1" }, () => {
      recordFailure(root, "f_b", "make", "bang");
      assert.equal(existsSync(logFiles(root).shared), false, "seen once: stays on this machine");
      recordFailure(root, "f_a", "npm test", "boom"); // second time: shared
      const shared = JSON.parse(readFileSync(logFiles(root).shared, "utf8"));
      assert.deepEqual(Object.keys(shared), ["f_a"]);
      recordFailure(root, "f_b", "make", "bang"); // f_b too now
      assert.deepEqual(Object.keys(JSON.parse(readFileSync(logFiles(root).shared, "utf8"))).sort(), ["f_a", "f_b"]);
    });
    assert.deepEqual(Object.keys(readLog(root)).sort(), ["f_a", "f_b"]);
  });
});

test("housekeeping: 30 days for entries without a lesson, 200 signatures at most", () => {
  const day = 24 * 3600 * 1000;
  const entry = (ageDays: number, extra = {}) => {
    const at = new Date(Date.now() - ageDays * day).toISOString();
    return { count: 1, firstAt: at, lastAt: at, command: "c", error: "e", ...extra };
  };
  const log: FailureLog = { old: entry(40), oldWithLesson: entry(40, { lessonId: "r_x" }), fresh: entry(1) };
  tidy(log);
  assert.deepEqual(Object.keys(log).sort(), ["fresh", "oldWithLesson"]);

  const many: FailureLog = {};
  for (let i = 0; i < 250; i++) many[`f_${i}`] = entry(0, { lastAt: new Date(Date.now() - i * 1000).toISOString() });
  tidy(many);
  assert.equal(Object.keys(many).length, 200);
  assert.ok(many.f_0 && !many.f_249, "the oldest go first");
});

test("secrets in a command or error never reach the log file", () => {
  const root = tempProject();
  const pw = ["Sup3r", "pw0rd", "x9"].join("");
  withEnv(clean, () => {
    // Callers scrub first; the log scrubs again on write, so even a raw string is not kept.
    updateLog(root, (log) => {
      log.f_s = { count: 1, firstAt: "2026-01-01", lastAt: "2026-01-01", command: `curl -u admin:${pw} https://example.com`, error: `password=${pw}` };
    });
  });
  assert.ok(!allBytes(memoryPaths(root).dir).includes(pw));
});

test("the project folder and the home folder are stored as . and ~", () => {
  const root = tempProject();
  const home = process.env.HOME!;
  assert.equal(cleanText(root, `fail in ${root}/src/a.ts and ${home}/.npm/x`), "fail in ./src/a.ts and ~/.npm/x");
});

test("an unchanged shared file is not rewritten", () => {
  const root = tempProject();
  withEnv({ NSIT_SHARE_FAILURES: "1" }, () => {
    recordFailure(root, "f_a", "npm test", "boom");
    recordFailure(root, "f_a", "npm test", "boom");
    const file = logFiles(root).shared;
    const a = readFileSync(file, "utf8");
    updateLog(root, () => 0);
    assert.equal(readFileSync(file, "utf8"), a);
  });
});
