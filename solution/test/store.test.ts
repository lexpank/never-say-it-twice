import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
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
  mutate(root, (rules) => ({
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
  assert.ok(load(root).rules[0]!.text.includes(MARK));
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
  writeFileSync(p.rules, JSON.stringify({ version: 1, rules: [{ id: "x" }, { id: "r_ok", text: "hand written", when: "2026-12-01T00:00:00Z" }] }));
  const l = load(root);
  assert.equal(l.rules.length, 1, "minimal hand-written rule is normalized and accepted");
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
  assert.throws(() => mutate(root, (r) => ({ rules: r, value: null })), /cannot write/);
  writeFileSync(p.rules, "{ not json");
  assert.throws(() => mutate(root, (r) => ({ rules: r, value: null })), /cannot write/);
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
  audit(root, { event: "test", note: `saw ${key}` });
  const log = readFileSync(memoryPaths(root).log, "utf8");
  assert.ok(!log.includes(key));
  assert.match(log, /"event":"test"/);
});
