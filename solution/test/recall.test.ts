import { test } from "node:test";
import assert from "node:assert/strict";
import { globToRegExp, matchesGlob, pathsIn, tokenMatchesAny } from "../src/recall/glob.ts";
import { deriveTopics, words } from "../src/recall/topics.ts";
import { select, isLive } from "../src/recall/select.ts";
import { rule } from "./helpers/project.ts";

test("glob table", () => {
  const cases: [string, string, boolean][] = [
    ["src/pages/checkout/**", "src/pages/checkout/Summary.tsx", true],
    ["src/pages/checkout/**", "src/pages/checkout/a/b/c.ts", true],
    ["src/pages/checkout/**", "src/pages/checkoutV2/x.ts", false],
    ["src/pages/checkout", "src/pages/checkout/Summary.tsx", true],
    ["src/pages/checkout", "src/pages/checkout", true],
    ["src/pages/checkout/", "src/pages/checkout/x.ts", true],
    ["src/pages/checkout", "src/pages/checkout-old/x.ts", false],
    ["**/*.test.ts", "a/b/c.test.ts", true],
    ["**/*.test.ts", "c.test.ts", true],
    ["**/*.test.ts", "c.test.tsx", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/a/b.ts", false],
    ["src/**/*.{ts,tsx}", "src/x/y.tsx", true],
    ["src/**/*.{ts,tsx}", "src/x/y.js", false],
    ["migrations/????_*.sql", "migrations/0001_init.sql", true],
    ["./src/a.ts", "src/a.ts", true],
    ["/src/a.ts", "./src/a.ts", true],
    ["src/a.ts", "src/a.tsx", false],
    ["src/pages/checkout/**", "src/pages/checkout", true],
    ["src/pages/checkout/**", "src/pages/checkout/", true],
    ["*.spec.ts", "src/x/a.spec.ts", true],
    ["*.spec.ts", "a.spec.ts", true],
    ["Makefile", "Makefile", true],
    ["Makefile", "sub/Makefile", true],
    ["Makefile", "sub/Makefile.bak", false],
    ["/Makefile", "sub/Makefile", false],
    ["src/*.spec.ts", "lib/src/a.spec.ts", false],
    ["docs/Makefile", "sub/docs/Makefile", false],
  ];
  for (const [g, p, want] of cases) assert.equal(matchesGlob(p, g), want, `${g} vs ${p}`);
  assert.ok(globToRegExp("a.b(c)").test("a.b(c)"), "regex characters are escaped");
});

test("pathsIn finds paths in prose and commands", () => {
  assert.deepEqual(pathsIn("please fix src/pages/checkout/Summary.tsx now"), ["src/pages/checkout/Summary.tsx"]);
  assert.deepEqual(pathsIn("rm -rf ./build/cache && ls"), ["build/cache"]);
  assert.deepEqual(pathsIn("look at Summary.tsx"), ["Summary.tsx"]);
  assert.deepEqual(pathsIn("sed -i '' src/pages/checkout/*.tsx"), ["src/pages/checkout/*.tsx"]);
  assert.deepEqual(pathsIn("ls src/pages/checkout|wc -l"), ["src/pages/checkout"]);
  assert.deepEqual(pathsIn("cp a.ts src/pages/checkout/>x"), ["a.ts", "src/pages/checkout/"]);
  assert.deepEqual(pathsIn("see https://example.com/docs, e.g. nothing"), [], "urls and prose are not paths");
});

test("commands and prompts that touch a rule's folder match, with globs and separators", () => {
  const globs = ["src/pages/checkout/**"];
  for (const cmd of [
    "sed -i '' src/pages/checkout/*.tsx",
    "ls src/pages/checkout|wc -l",
    "cp a.ts src/pages/checkout/>x",
    "rm -rf src/pages/checkout",
    "git checkout -- src/pages/checkout",
    "cat src/pages/**/*.tsx",
  ])
    assert.ok(pathsIn(cmd).some((t) => tokenMatchesAny(t, globs)), cmd);
  assert.ok(!pathsIn("ls src/pages/cart/*.tsx").some((t) => tokenMatchesAny(t, globs)));
  assert.ok(!pathsIn("rm src/pages/checkoutV2").some((t) => tokenMatchesAny(t, globs)));
});

test("topics: words, stems, derivation", () => {
  assert.deepEqual([...words("Don't run the migrations from now on")].sort(), ["migration"]);
  assert.deepEqual(deriveTopics("Leave the checkout pages alone until the redesign merges", ["src/pages/checkout/**"]), ["checkout", "redesign", "merge"]);
  assert.deepEqual(deriveTopics("Use pnpm, not npm"), ["pnpm"]);
});

const checkout = rule({ id: "r_co", text: "Leave checkout alone", kind: "constraint", scope: { paths: ["src/pages/checkout/**"], topics: ["checkout"] } });
const pnpm = rule({ id: "r_pn", text: "Use pnpm", scope: { commands: ["\\bnpm\\b"], topics: ["pnpm", "npm"] } });
const editOnly = rule({ id: "r_ed", text: "No edits to generated files", scope: { paths: ["src/gen/**"], tools: ["Edit", "Write"] } });
const wide = rule({ id: "r_wide", text: "Answer in British English", scope: { topics: ["english"] } });
const rules = [checkout, pnpm, editOnly, wide];
const ids = (ms: { rule: { id: string } }[]) => ms.map((m) => m.rule.id);

test("action recall: path, command, tool; never project-wide rules", () => {
  assert.deepEqual(ids(select(rules, { tool: "Read", path: "src/pages/checkout/Summary.tsx" })), ["r_co"]);
  assert.deepEqual(ids(select(rules, { tool: "Edit", path: "src/lib/x.ts" })), []);
  assert.deepEqual(ids(select(rules, { tool: "Bash", command: "npm install left-pad" })), ["r_pn"]);
  assert.deepEqual(ids(select(rules, { tool: "Bash", command: "pnpm install" })), []);
  assert.deepEqual(ids(select(rules, { tool: "Bash", command: "rm src/pages/checkout/old.ts" })), ["r_co"], "path inside a command");
  assert.deepEqual(ids(select(rules, { tool: "Edit", path: "src/gen/api.ts" })), ["r_ed"]);
  assert.deepEqual(ids(select(rules, { tool: "Read", path: "src/gen/api.ts" })), ["r_ed"], "tools are ignored when paths are given");
  const toolsOnly = rule({ id: "r_to", text: "No edits at all", scope: { tools: ["edit"] } });
  assert.deepEqual(ids(select([toolsOnly], { tool: "Edit", path: "a.ts" })), ["r_to"], "tool names compare case-insensitively");
  assert.deepEqual(ids(select([toolsOnly], { tool: "Read", path: "a.ts" })), []);
});

test("prompt recall: topics and mentioned paths", () => {
  assert.deepEqual(ids(select(rules, { prompt: "can you refactor the checkout summary?" })), ["r_co"]);
  assert.deepEqual(ids(select(rules, { prompt: "open src/pages/checkout/Summary.tsx" })), ["r_co"]);
  assert.deepEqual(ids(select(rules, { prompt: "add a dependency with npm" })), ["r_pn"]);
  assert.deepEqual(ids(select(rules, { prompt: "fix the header styles" })), []);
});

test("exclusions, expiry, status, limit and ranking", () => {
  assert.deepEqual(ids(select(rules, { prompt: "checkout" }, { exclude: new Set(["r_co"]) })), []);
  const past = rule({ id: "r_past", scope: { topics: ["deploy"] }, expires: { type: "date", at: "2020-01-01" } });
  const gone = rule({ id: "r_gone", scope: { topics: ["deploy"] }, status: "superseded" });
  assert.equal(isLive(past), false);
  assert.deepEqual(ids(select([past, gone], { prompt: "deploy now" })), []);
  const many = Array.from({ length: 6 }, (_, i) =>
    rule({ id: `r_${i}`, kind: i === 4 ? "constraint" : "preference", when: `2026-12-0${i + 1}T00:00:00Z`, scope: { topics: ["deploy"] } }),
  );
  assert.deepEqual(ids(select(many, { prompt: "deploy" })), ["r_5", "r_4", "r_3"], "newest first (kind no longer ranks)");
});

test("readable shows a command pattern as words (\\s is a space, not an s)", async () => {
  const { readable } = await import("../src/recall/format.ts");
  assert.equal(readable("\\bnpm\\s+(install|i|ci)\\b"), "npm (install|i|ci)");
  assert.equal(readable("git push\\s+--force"), "git push --force");
  assert.equal(readable("\\bnpx\\b"), "npx");
  assert.equal(readable("node\\s+-e\\s+\\S+"), "node -e …");
  assert.equal(readable("a\\.b"), "a.b");
});

test("readable hides the plugin's own wrapper prefix and word tail", async () => {
  const { readable } = await import("../src/recall/format.ts");
  const { WRAPPER_PREFIX, WORDS_TAIL } = await import("../src/enforce/saferegex.ts");
  assert.equal(readable(`${WRAPPER_PREFIX}npm\\s+test(?:\\s|$)`), "npm test");
  assert.equal(readable(`${WRAPPER_PREFIX}git\\s+push${WORDS_TAIL}`), "git push …");
});

test("describeScope shows command patterns as a person writes them, not the wrapper regex", async () => {
  const { describeScope } = await import("../src/recall/format.ts");
  const { WRAPPER_PREFIX } = await import("../src/enforce/saferegex.ts");
  const r = rule({ text: "Run make unit", scope: { commands: [`${WRAPPER_PREFIX}make\\s+test(?:\\s|$)`, "\\bnpm\\b"] } });
  assert.equal(describeScope(r), "commands `make test`, `npm`");
});
