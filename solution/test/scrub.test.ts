import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MARK, scrub, scrubDeep, mostlySecret, readEnvValues } from "../src/secrets/scrub.ts";
import { fakeSecrets, fakePrivateKey, shapelessSecret } from "./helpers/fake-secrets.ts";

const wrappers: [string, (s: string) => string][] = [
  ["prose", (s) => `Use the key ${s} when calling the API.`],
  ["env line", (s) => `MY_VALUE=${s}`],
  ["json", (s) => JSON.stringify({ value: s })],
  ["shell", (s) => `curl -H "X-Key: ${s}" https://example.com`],
  ["end of text", (s) => s],
];

for (const { kind, value } of fakeSecrets()) {
  for (const [where, wrap] of wrappers) {
    test(`removes ${kind} in ${where}`, () => {
      const r = scrub(wrap(value));
      assert.ok(!r.text.includes(value), r.text);
      assert.ok(r.text.includes(MARK));
      assert.ok(r.redactions.length > 0);
    });
  }
}

test("removes a private key block", () => {
  const key = fakePrivateKey();
  const r = scrub(`here:\n${key}\nend`);
  assert.ok(!r.text.includes("PRIVATE KEY"));
  assert.ok(r.text.startsWith("here:\n"));
});

test("removes URL credentials but keeps scheme and host", () => {
  const r = scrub(["postgres://admin:", "hunter2hunter2", "@db.internal:5432/app"].join(""));
  assert.equal(r.text, `postgres://${MARK}@db.internal:5432/app`);
});

test("removes bearer tokens", () => {
  const r = scrub(["Authorization: Bearer ", "abcDEF123456ghiJKL789mno"].join(""));
  assert.ok(!r.text.includes("abcDEF123456"));
});

test("assignment: keeps the name, drops the value", () => {
  assert.equal(scrub("API_KEY=hunter2isnotgood").text, `API_KEY=${MARK}`);
  assert.equal(scrub('password: "letmein99"').text, `password: "${MARK}"`);
  assert.equal(scrub("db_password = 'qwerty123'").text, `db_password = '${MARK}'`);
  assert.equal(scrub(`{"client_secret": "abc12345"}`).text, `{"client_secret": "${MARK}"}`);
});

test("assignment: leaves placeholders and references alone", () => {
  for (const s of [
    "API_KEY=${API_KEY}",
    "token: process.env.GITHUB_TOKEN",
    "password: <your password>",
    "secret = true",
    "auth_key=xxxx",
  ]) {
    assert.equal(scrub(s).text, s, s);
  }
});

test("project env values are removed wherever they appear", () => {
  const dir = mkdtempSync(join(tmpdir(), "nsit-env-"));
  const secret = shapelessSecret();
  writeFileSync(
    join(dir, ".env"),
    `# comment\nexport DB_PASS="${secret}"\nDEBUG=true\nPORT=3000\nNODE_ENV=production\nSHORT=abc\n`,
  );
  writeFileSync(join(dir, ".env.example"), "EXAMPLE_ONLY=example-value-not-secret\n");
  const values = readEnvValues(dir);
  assert.deepEqual(values, [secret]);
  const r = scrub(`connect with ${secret} as the password`, { envValues: values });
  assert.equal(r.text, `connect with ${MARK} as the password`);
});

test("ordinary text survives untouched", () => {
  for (const s of [
    "Don't touch src/pages/checkout until the redesign PR is merged",
    "Run tests with `npm run test:unit -- --runInBand` because jest workers hang in CI",
    "commit 3f786850e387550fdab836ed7e6dc881de23001b fixed the migration",
    "request id 123e4567-e89b-12d3-a456-426614174000 failed",
    "see packages/frontend/src/components/checkout-summary-panel-container.tsx",
    "use the token bucket rate limiter in src/lib/rate-limit.ts",
    "the API key lives in .env as STRIPE_KEY; never print it",
  ]) {
    assert.equal(scrub(s).text, s, s);
  }
});

test("scrubDeep walks objects and arrays", () => {
  const [gh] = fakeSecrets().filter((f) => f.kind === "github classic");
  const out: { kind: string }[] = [];
  const res = scrubDeep({ a: [`x ${gh!.value}`], b: { c: 1, d: "fine" } }, { envValues: [] }, out);
  assert.deepEqual(res, { a: [`x ${MARK}`], b: { c: 1, d: "fine" } });
  assert.equal(out.length, 1);
});

test("mostlySecret flags notes that are mostly holes", () => {
  const [gh] = fakeSecrets();
  const orig = gh!.value;
  assert.equal(mostlySecret(orig, scrub(orig).text), true);
  const note = `Use the staging key, ask ops for it: ${orig}`;
  assert.equal(mostlySecret(note, scrub(note).text), false);
});
