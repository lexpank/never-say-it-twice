import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load, mutate, newId } from "../src/store/store.ts";
import { memoryPaths, projectRoot } from "../src/store/paths.ts";
import { withLock } from "../src/store/lock.ts";
import { audit } from "../src/util/log.ts";
import { MARK } from "../src/secrets/scrub.ts";
import { allBytes, rule, tempProject } from "./helpers/project.ts";
import { fakeSecrets, shapelessSecret } from "./helpers/fake-secrets.ts";

test("empty project: load gives no rules and writes nothing", () => {
  const root = tempProject();
  assert.deepEqual(load(root).rules, []);
  assert.equal(existsSync(join(root, ".claude")), false);
});

test("mutate writes rules.json, sorted and pretty, plus the memory .gitignore", () => {
  const root = tempProject();
  mutate(root, (rules) => ({
    rules: [...rules, rule({ id: "r_b", when: "2026-12-06T10:00:00Z" }), rule({ id: "r_a", when: "2026-12-05T10:00:00Z" })],
    value: null,
  }));
  const p = memoryPaths(root);
  const file = JSON.parse(readFileSync(p.rules, "utf8"));
  assert.equal(file.version, 1);
  assert.deepEqual(file.rules.map((r: { id: string }) => r.id), ["r_a", "r_b"]);
  assert.match(readFileSync(p.rules, "utf8"), /^\{\n {2}"version": 1,/);
  assert.match(readFileSync(p.gitignore, "utf8"), /log\.jsonl/);
  assert.equal(load(root).rules.length, 2);
});

test("mutate returns fn's value", () => {
  const root = tempProject();
  const r = mutate(root, (rules) => ({ rules, value: 42 }));
  assert.equal(r.value, 42);
});

test("secrets in any field are removed before they reach disk", () => {
  const root = tempProject();
  const secrets = fakeSecrets().map((s) => s.value);
  const res = mutate(root, (rules) => ({
    rules: [
      ...rules,
      rule({
        text: `Deploy with the staging token ${secrets[0]} from the vault`,
        why: `because ${secrets[1]} was rotated`,
        scope: { commands: [`curl -H 'X: ${secrets[2]}'`], topics: ["deploy"] },
      }),
    ],
    value: null,
  }));
  const bytes = allBytes(join(root, ".claude"));
  for (const s of secrets.slice(0, 3)) assert.ok(!bytes.includes(s));
  assert.equal(res.rejected.length, 1); // a secret inside a command regex refuses the whole new rule
  assert.equal(load(root).rules.length, 0);
});

test("project .env values are removed even with no recognisable shape", () => {
  const root = tempProject();
  const secret = shapelessSecret();
  writeFileSync(join(root, ".env"), `DB_PASS=${secret}\n`);
  mutate(root, (rules) => ({ rules: [...rules, rule({ text: `The db password is ${secret}, use it in tests` })], value: null }));
  assert.ok(!allBytes(join(root, ".claude")).includes(secret));
});

test("a rule that is mostly secret is rejected, not stored", () => {
  const root = tempProject();
  const key = fakeSecrets()[2]!.value;
  const r = mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_bad", text: key })], value: null }));
  assert.deepEqual(r.rejected, ["r_bad"]);
  assert.equal(load(root).rules.length, 0);
  assert.ok(!allBytes(join(root, ".claude")).includes(key));
});

test("invalid hand-edited records are kept but skipped", () => {
  const root = tempProject();
  const p = memoryPaths(root);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.rules, JSON.stringify({ version: 1, rules: [{ id: "x" }, { text: "hand written rule" }] }));
  const l = load(root);
  assert.equal(l.rules.length, 1, "a rule with only text is normalized and accepted");
  assert.equal(l.rules[0]!.id, load(root).rules[0]!.id, "its id is stable across reads");
  assert.equal(l.invalid.length, 1);
  mutate(root, (rules) => ({ rules: [...rules, rule()], value: null }));
  const file = JSON.parse(readFileSync(p.rules, "utf8"));
  assert.equal(file.rules.length, 3, "invalid record survives a write");
});

test("a newer or broken file is never overwritten", () => {
  const root = tempProject();
  const p = memoryPaths(root);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.rules, JSON.stringify({ version: 99, rules: [] }));
  assert.throws(() => mutate(root, (r) => ({ rules: r, value: null })), /newer than this plugin/);
  writeFileSync(p.rules, "{ not json");
  assert.throws(() => mutate(root, (r) => ({ rules: r, value: null })), /not valid JSON/);
  assert.equal(readFileSync(p.rules, "utf8"), "{ not json");
});

test("an invalid rule from fn is refused", () => {
  const root = tempProject();
  assert.throws(() => mutate(root, () => ({ rules: [rule({ who: "nobody" as never })], value: null })), /invalid rule/);
});

test("20 parallel writers: no lost updates, valid JSON", async () => {
  const root = tempProject();
  const child = join(import.meta.dirname, "helpers", "mutate-child.ts");
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      new Promise<void>((resolve, reject) => {
        const c = spawn(process.execPath, [child, root, String(i)], { stdio: ["ignore", "ignore", "pipe"] });
        let err = "";
        c.stderr.on("data", (d) => (err += d));
        c.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(err))));
      }),
    ),
  );
  const rules = load(root).rules;
  assert.equal(rules.length, 20);
  assert.equal(new Set(rules.map((r) => r.text)).size, 20);
});

test("a stale lock is broken", () => {
  const root = tempProject();
  const p = memoryPaths(root);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.lock, "99999 old\n");
  const old = new Date(Date.now() - 60_000);
  utimesSync(p.lock, old, old);
  assert.equal(withLock(p.lock, () => "ok"), "ok");
  assert.equal(existsSync(p.lock), false);
});

test("a live lock times out", () => {
  const root = tempProject();
  const p = memoryPaths(root);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.lock, "99999 now\n");
  assert.throws(() => withLock(p.lock, () => "x", 100), /busy/);
});

test("newId is r_ + 8 chars and unique", () => {
  const ids = new Set(Array.from({ length: 1000 }, newId));
  assert.equal(ids.size, 1000);
  for (const id of ids) assert.match(id, /^r_[a-z2-9]{8}$/);
});

test("projectRoot prefers CLAUDE_PROJECT_DIR, then the nearest .git", () => {
  const root = tempProject();
  const sub = join(root, "a", "b");
  mkdirSync(sub, { recursive: true });
  const saved = process.env.CLAUDE_PROJECT_DIR;
  delete process.env.CLAUDE_PROJECT_DIR;
  try {
    assert.equal(projectRoot(sub), root);
    process.env.CLAUDE_PROJECT_DIR = sub;
    assert.equal(projectRoot("/"), sub);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = saved;
  }
});

test("audit log lines are scrubbed", () => {
  const root = tempProject();
  const key = fakeSecrets()[0]!.value;
  mkdirSync(memoryPaths(root).dir, { recursive: true });
  audit(root, { event: "test", note: `saw ${key}` });
  const log = readFileSync(memoryPaths(root).log, "utf8");
  assert.ok(!log.includes(key));
  assert.match(log, /"event":"test"/);
});

test("other top-level shapes are never overwritten", () => {
  for (const body of [`[{"text":"hand rule"}]`, `{"version":1,"rules":{"a":1}}`, `{"version":"2","rules":[]}`, `null`, `{"rules":[]}`]) {
    const root = tempProject();
    const p = memoryPaths(root);
    mkdirSync(p.dir, { recursive: true });
    writeFileSync(p.rules, body);
    assert.ok(load(root).readOnly, body);
    assert.throws(() => mutate(root, (r) => ({ rules: r, value: null })), /left untouched/, body);
    assert.equal(readFileSync(p.rules, "utf8"), body);
  }
});

test("old counters (stats, enforce.violations) are dropped on the next write", () => {
  const root = tempProject();
  const p = memoryPaths(root);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(
    p.rules,
    JSON.stringify({ version: 1, rules: [{ ...rule({ id: "r_old" }), stats: { surfaced: 3 }, enforce: { match: { tool: "Edit" }, mode: "remind", violations: 2 } }] }),
  );
  mutate(root, (r) => ({ rules: r, value: null }));
  const raw = readFileSync(p.rules, "utf8");
  assert.doesNotMatch(raw, /surfaced|violations/);
});

test("redacted rules are stable across many writes", () => {
  const root = tempProject();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_pw", text: "The staging db password: hunter2xyz, ask ops to rotate it" })], value: null }));
  const first = load(root).rules[0]!.text;
  for (let i = 0; i < 4; i++) mutate(root, (r) => ({ rules: r, value: null }));
  assert.equal(load(root).rules[0]!.text, first);
  assert.equal(first, `The staging db password: ${MARK}, ask ops to rotate it`);
});

test("paths in scope and anchors survive scrubbing", () => {
  const root = tempProject();
  const paths = ["src/legacy/OldCheckoutV1Component.jsx", "migrations/20240115_add_users_table.sql", "packages/design-system-components-v2/buttons/**"];
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_p", scope: { paths }, anchors: paths })], value: null }));
  const r = load(root).rules[0]!;
  assert.deepEqual(r.scope.paths, paths);
  assert.deepEqual(r.anchors, paths);
});

test("every write is recorded in the audit log, with ids only", () => {
  const root = tempProject();
  mutate(root, (rules) => ({ rules: [...rules, rule({ id: "r_logme" })], value: null }));
  const line = JSON.parse(readFileSync(memoryPaths(root).log, "utf8").trim().split("\n").pop()!);
  assert.equal(line.event, "store-write");
  assert.deepEqual(line.added, ["r_logme"]);
});

test("audit() does not create .claude/memory in an untouched project", () => {
  const root = tempProject();
  audit(root, { event: "hook-error", error: "x" });
  assert.equal(existsSync(join(root, ".claude")), false);
});

test("only store/persist.ts writes plugin files: no other module writes files (except the lock file and the constant .gitignore)", () => {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const bad = walk(join(import.meta.dirname, "../src")).filter((f) => !/store\/(?:persist|lock)\.ts$/.test(f) && /\b(?:atomicWrite|appendFileSync|writeFileSync|writeSync)\b/.test(readFileSync(f, "utf8")));
  // the one allowed exception: ensureMemoryDir writes the constant .gitignore
  assert.deepEqual(bad.map((f) => f.slice(-14)), ["store/store.ts"]);
  assert.deepEqual(readFileSync(bad[0]!, "utf8").match(/\b(?:writeFileSync|writeSync|appendFileSync)\(.*/g), ["writeFileSync(paths.gitignore, MEMORY_GITIGNORE);"]);
});
