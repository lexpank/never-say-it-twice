import { tmpDir } from "./helpers/tmp.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MARK, scrub, scrubDeep, mostlySecret, readEnvValues, wordy, parseDotenv, walkEnv, containsKnown } from "../src/secrets/scrub.ts";
import { fakeSecrets, fakePrivateKey, shapelessSecret, secretForms } from "./helpers/fake-secrets.ts";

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
  // The shape detectors must work on their own, not only because the entropy detector also fires.
  if (kind !== "random high-entropy") {
    test(`removes ${kind} with the entropy detector off`, () => {
      const r = scrub(`token in prose ${value} here`, { envValues: [], noEntropy: true });
      assert.ok(!r.text.includes(value), r.text);
    });
  }
}

for (const { form, value } of secretForms()) {
  test(`removes the secret in: ${form.replace(value, "<secret>")}`, () => {
    const r = scrub(form);
    assert.ok(!r.text.includes(value), r.text);
  });
}

test("secret-named environment variables are treated as secrets", () => {
  const v = shapelessSecret();
  const values = readEnvValues(undefined, { MY_SERVICE_API_KEY: v, GITHUB_TOKEN: "abc", SSH_AUTH_SOCK: "/run/user/1000/agent.sock", HOME: "/home/x" });
  assert.deepEqual(values, [v]);
});

test("scrub is idempotent on everything in the corpus", () => {
  const inputs = [
    ...fakeSecrets().flatMap(({ value }) => wrappers.map(([, w]) => w(value))),
    ...secretForms().map((f) => f.form),
    "password: hunter2xyz, then token=abc12 and Password: X9",
    fakePrivateKey(),
  ];
  for (const x of inputs) {
    const once = scrub(x).text;
    assert.equal(scrub(once).text, once, x);
  }
});

test("removes a private key block", () => {
  const key = fakePrivateKey();
  const r = scrub(`here:\n${key}\nend`);
  assert.ok(!r.text.includes("PRIVATE KEY"));
  assert.ok(r.text.startsWith("here:\n"));
});

test("removes URL credentials but keeps scheme and host", () => {
  const r = scrub(["postgres://admin:", "hunter2hunter2", "@db.internal:5432/app"].join(""));
  assert.equal(r.text, ["postgres://admin:", MARK, "@db.internal:5432/app"].join(""));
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
  const dir = tmpDir("nsit-env-");
  const secret = shapelessSecret();
  writeFileSync(
    join(dir, ".env"),
    `# comment\nexport DB_PASS="${secret}"\nDEBUG=true\nPORT=3000\nNODE_ENV=production\nSHORT=abc\n`,
  );
  writeFileSync(join(dir, ".env.example"), "EXAMPLE_ONLY=example-value-not-secret\n");
  const values = readEnvValues(dir, {});
  assert.deepEqual(values, [secret]); // PORT=3000 is not secret-named, so it does not count (D1)
  const r = scrub(`connect with ${secret} as the password`, { envValues: values });
  assert.equal(r.text, `connect with ${MARK} as the password`);
});

test("ordinary text survives untouched", () => {
  for (const s of [
    "src/legacy/OldCheckoutV1Component.jsx is dead code",
    "migrations/20240115_add_users_table.sql must not be edited",
    "/Users/alice/work/acme-web/src/AppRouter.tsx",
    "@company/design-system-components-v2/buttons/PrimaryButton",
    "s3://analytics-bucket/raw/events/2024/01/events-part-00001.parquet",
    "useGetUserProfileQueryV2WithPagination3 returns stale data",
    "token: refresh",
    "pwd: always run from the repo root",
    "fetch(url, { credentials: 'include' })",
    "const token = getToken();",
    "read the key from config.apiKey",
    "a 40-char sha: 3f786850e387550fdab836ed7e6dc881de23001b",
    "integrity sha512-9xNnGHsBpqWLvZcEwRkqfQ2LmCEOVuEQ6CFiMkoPkfNPD9MZYHMsgdKWUk5w6Ps8zJyWs3tcWGZ8MB0dhXKJ0g==",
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
  assert.equal(mostlySecret(scrub(orig).text), true);
  const note = `Use the staging key, ask ops for it: ${orig}`;
  assert.equal(mostlySecret(scrub(note).text), false);
});

test("wordy tells identifiers from random strings", () => {
  for (const w of ["OldCheckoutV1Component", "checkout-summary-panel-container", "test_user_authentication_flow_v3"]) assert.equal(wordy(w), true, w);
  for (const r of fakeSecrets().filter((f) => f.kind === "random high-entropy")) assert.equal(wordy(r.value), false);
});

test("dotenv parser: export, colon, quotes, multi-line, escapes, inline comments", () => {
  const body = ["export A=one1", "B: two2", "C='th ree'", "D=\"fo\\nur\"", "E=\"line1", "line2\"", "F=val # note", "G=a#b", "# H=no", "I=`bt`"].join("\n");
  const got = parseDotenv(body).map((x) => x.value);
  for (const v of ["one1", "two2", "th ree", "fo\nur", "line1\nline2", "val", "a#b", "bt"]) assert.ok(got.includes(v), v);
  assert.ok(!got.includes("no"));
});

test("walkEnv: deep files and .envrc found; samples, symlinks and skipped folders ignored", () => {
  const dir = tmpDir("nsit-walk-");
  for (const d of ["a/b/c", "node_modules/x", "a/b/c/d/e/f/g/h"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "a/b/c/.env"), "K_PASS=1234\n");
  writeFileSync(join(dir, ".envrc"), "export Z_PASS=abcd\n");
  writeFileSync(join(dir, ".env.example"), "Q=nope\n");
  writeFileSync(join(dir, "node_modules/x/.env"), "Q_PASS=nope\n");
  writeFileSync(join(dir, "a/b/c/d/e/f/g/h/.env"), "Q_PASS=toodeep\n");
  const files = walkEnv(dir).map((f) => f.slice(dir.length + 1)).sort();
  assert.deepEqual(files, [".envrc", "a/b/c/.env"]);
});

test("short known values match on token boundaries; containsKnown names the variable", () => {
  const ctx = { envValues: ["3000", "Zq9x"], envNames: { "3000": "PORT", Zq9x: "SHORT" } };
  assert.equal(scrub("port 30001 and 3000 and Zq9x.", ctx).text, `port 30001 and ${MARK} and ${MARK}.`);
  assert.equal(scrub(scrub("x 3000", ctx).text, ctx).text, `x ${MARK}`);
  assert.equal(containsKnown("use Zq9x", ctx), "SHORT");
  assert.equal(containsKnown("use Zq9xy", ctx), undefined);
});

test("N1-N3, P3: composite .env values, parser, escaped boundaries, process env URLs", async () => {
  const { parseDotenv, contextFor, scrub, MARK } = await import("../src/secrets/scrub.ts");
  const { tempProject } = await import("./helpers/project.ts");
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = tempProject();
  writeFileSync(join(root, ".env"), `DATABASE_URL=${["postgres://app:", "Pw7x9", "@db.local/app"].join("")}\n`+'CREDS_TOKEN={"key":"Js7k2"}\nPAD_PASS="  Pd7q1  "\nBAD_PASS="Un7t3\nNEXT_PASS=after\nSHORT_PASS=Zq9x\n');
  const ctx = contextFor(root);
  for (const v of ["Pw7x9", "Js7k2", "Pd7q1", "Un7t3", "after"]) assert.ok(scrub(`x ${v} y`, ctx).text.includes(MARK), v);
  assert.ok(scrub("a\\nZq9x and %0AZq9x, ", ctx).text.split(MARK).length === 3);
  assert.ok(scrub("Zq9xy", ctx).text === "Zq9xy");
  assert.deepEqual(parseDotenv('A="x\nB=1').map((e) => e.name), ["A", "A", "B"]);
  const vals = readEnvValues(undefined, { CACHE_URL: ["redis://u:", "Rd5m8z", "@host/0"].join(""), GIT_ASKPASS: "/usr/lib/git-core/askpass-helper" });
  assert.ok(vals.includes("Rd5m8z"));
  assert.ok(!vals.includes("/usr/lib/git-core/askpass-helper"));
});

test("N4: an object key that would be redacted is dropped with its value", () => {
  const key = fakeSecrets()[2]!.value;
  const out = scrubDeep({ ok: "fine", [key]: "v", nested: { [key]: 1, keep: 2 } }, { envValues: [] });
  assert.deepEqual(out, { ok: "fine", nested: { keep: 2 } });
});

test("N8/P2: the walk skips venv, env, .next, coverage, __pycache__, .cache; a .env written later at the root is seen", () => {
  const root = tmpDir("nsit-walk-");
  for (const d of ["venv", "env", ".next", "coverage", "__pycache__", ".cache", "app"]) {
    mkdirSync(join(root, d));
    writeFileSync(join(root, d, ".env"), "A=1\n");
  }
  assert.deepEqual(walkEnv(root), [join(root, "app/.env")]);
  assert.deepEqual(readEnvValues(root, {}), []);
  writeFileSync(join(root, ".env"), "B_PASS=Wq7k2\n");
  assert.deepEqual(readEnvValues(root, {}), ["Wq7k2"]);
});

test("D1: short non-secret-named values (GIT_BRANCH=main, PORT=3000, DB_USER=postgres) do not count; secret-named 4+ and long random ones do", () => {
  const dir = tmpDir("nsit-d1-");
  writeFileSync(join(dir, ".env"), `GIT_BRANCH=main\nPORT=3000\nDB_USER=postgres\nHOST=db.internal.example\nAPP_DIR=/srv/app/data\nBLOB=aB3dE5gH7k\nDB_PASS=hunt3r\nAPI_TOKEN=Zq9x\nURL=${["https://bobby:", "p4ss", "@example.com/x"].join("")}\n`);
  const v = readEnvValues(dir, {});
  for (const x of ["main", "3000", "postgres", "db.internal.example", "/srv/app/data"]) assert.ok(!v.includes(x), x);
  for (const x of ["aB3dE5gH7k", "hunt3r", "Zq9x", "p4ss", "bobby"]) assert.ok(v.includes(x), x);
});

test("PIN, OTP and numbered KEY variables count as secret-named (short values)", () => {
  const dir = tmpDir("nsit-pin-");
  const pin = "W" + "v3k8", otp = "4" + "8213", k1 = "Kk" + "7q";
  writeFileSync(join(dir, ".env"), `PIN=${pin}\nLOGIN_OTP=${otp}\nKEY1=${k1}x\nGIT_BRANCH=main\n`);
  const values = readEnvValues(dir, {});
  for (const v of [pin, otp, k1 + "x"]) assert.ok(values.includes(v), v);
  assert.ok(!values.includes("main"));
  assert.ok(!scrub(`./login --pin ${pin}`, { envValues: values }).text.includes(pin));
});
