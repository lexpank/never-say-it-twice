// One test per row of the persistence policy table (spec/15-secrets.md §3.3), with a short .env value planted deep.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { persist } from "../src/store/persist.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { MARK } from "../src/secrets/scrub.ts";
import { actionLabel } from "../src/learn/failure.ts";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { tempProject } from "./helpers/project.ts";

const SECRET = "Zq9x";
function project() {
  const root = tempProject();
  mkdirSync(join(root, "a/b/c"), { recursive: true });
  writeFileSync(join(root, "a/b/c/.env"), `DB_PASS=${SECRET}\n`);
  mkdirSync(memoryPaths(root).state, { recursive: true });
  return root;
}
const written = (f: string) => readFileSync(f, "utf8");

test("session: no prompt text, bash samples with a .env value dropped, clipped after scrubbing, reason clipped", () => {
  const root = project();
  const f = join(root, "s.json");
  persist(root, "session", f, {
    turn: { signal: "weak", snippet: `the pin is ${SECRET}`, captured: false, broken: [] },
    bash: [`login ${SECRET}`, "ls " + "x".repeat(400)],
    failures: { main: [{ command: `curl ${SECRET}`, sig: "f_1" }, { command: "make", sig: "f_2" }] },
    denials: { r_abcdefgh: { fp: "a".repeat(40), label: `npm i ${SECRET} ${"z ".repeat(150)}`, at: 1 }, r_long: { fp: "d".repeat(40), label: "z ".repeat(150), at: 1 }, r_bad: { fp: "not hex", label: "x", at: 1 } },
    holds: { t_1: { rule: "r_abcdefgh", fp: "b".repeat(40), label: "ok", reason: `${SECRET} ${"y".repeat(300)}`, at: 1 } },
    grants: { r_abcdefgh: { fp: "c".repeat(40), expires: 2, reason: `${SECRET} ${"y".repeat(300)}` } },
  });
  const s = JSON.parse(written(f));
  assert.equal(s.turn.snippet, undefined);
  assert.equal(s.bash.length, 1);
  assert.equal(s.bash[0].length, 300);
  assert.deepEqual(s.failures.main.map((x: any) => x.sig), ["f_2"]);
  for (const r of [s.holds.t_1.reason, s.grants.r_abcdefgh.reason]) assert.ok(r.length <= 120 && r.startsWith(MARK));
  assert.equal(s.denials.r_abcdefgh.label, "(withheld)", "a label with a .env value is withheld");
  assert.equal(s.denials.r_long.label.length, 120);
  assert.equal(s.denials.r_bad, undefined, "a fingerprint that is not hex is dropped");
  assert.ok(!written(f).includes(SECRET));
});

test("failures: an entry with a .env value is dropped; others are scrubbed then clipped", () => {
  const root = project();
  const f = join(root, "f.json");
  persist(root, "failures", f, {
    f_1: { count: 1, firstAt: "", lastAt: "", command: `x ${SECRET}`, error: "boom" },
    f_2: { count: 1, firstAt: "", lastAt: "", command: "make", error: `${"z".repeat(290)} password: hunter22x` },
  });
  const s = JSON.parse(written(f));
  assert.deepEqual(Object.keys(s), ["f_2"]);
  assert.ok(s.f_2.error.length <= 300 && !s.f_2.error.includes("hunter22x"));
});

test("stats: action is a command family; a path with a .env value is withheld", () => {
  const root = project();
  assert.equal(actionLabel(root, { tool: "Bash", command: `npm install --token ${SECRET} left-pad` }), "npm install");
  assert.equal(actionLabel(root, { tool: "Edit", path: `src/${SECRET}/x.ts` }), "Edit (path withheld)");
  const f = join(root, "st.json");
  persist(root, "stats", f, { r_abcdefgh: { surfaced: 1, violations: [{ at: "2026-01-01T00:00:00.000Z", session: "s", action: `Edit ${SECRET}` }] } });
  assert.ok(!written(f).includes(SECRET));
});

test("audit: free strings are scrubbed and clipped to 120; ids and events stay whole", () => {
  const root = project();
  const f = join(root, "log.jsonl");
  persist(root, "audit", f, { event: "tool-error", rule: "r_abcdefgh", error: `${SECRET} ${"e".repeat(300)}` });
  const e = JSON.parse(written(f));
  assert.equal(e.event, "tool-error");
  assert.equal(e.rule, "r_abcdefgh");
  assert.ok(e.error.length <= 120 && !e.error.includes(SECRET));
});

test("curate: a line with a .env value is not cached; a bad hintKey is dropped", () => {
  const root = project();
  const f = join(root, "c.json");
  persist(root, "curate", f, { lines: [{ file: "CLAUDE.md", line: 1, text: `pin ${SECRET}`, raw: `pin ${SECRET}` }, { file: "CLAUDE.md", line: 2, text: "Use pnpm always", raw: "Use pnpm always" }], hintKey: SECRET + "zzzzzzzz" });
  const c = JSON.parse(written(f));
  assert.equal(c.lines.length, 1);
  assert.equal(c.hintKey, undefined);
});

test("life: why scrubbed and clipped; tips and bases keep only shas under clean branch names", () => {
  const root = project();
  const f = join(root, "l.json");
  persist(root, "life", f, {
    stale: { r_abcdefgh: { why: `${SECRET} ${"w".repeat(300)}`, at: "2026-01-01T00:00:00.000Z" } },
    tips: { main: "abcdef1234567", [`feat/${SECRET}`]: "abcdef1234567", other: "not a sha" },
    bases: {}, squash: { "abcdef1|1234567": true, junk: true },
  });
  const l = JSON.parse(written(f));
  assert.ok(l.stale.r_abcdefgh.why.length <= 200);
  assert.deepEqual(Object.keys(l.tips), ["main"]);
  assert.deepEqual(Object.keys(l.squash), ["abcdef1|1234567"]);
  assert.ok(!written(f).includes(SECRET));
});

test("rulesmd: rendered from clean rules and scrubbed as a whole", () => {
  const root = project();
  const f = join(root, "RULES.md");
  persist(root, "rulesmd", f, [{ id: "r_abcdefgh", text: `old rule mentions ${SECRET}`, who: "user", when: "2026-01-01T00:00:00.000Z", kind: "decision", scope: {}, status: "active" }]);
  assert.ok(!written(f).includes(SECRET));
});

test("T8: a refused replacement changes nothing; a passing one supersedes", () => {
  const root = project();
  const call = (name: string, args: Record<string, unknown>) => {
    const r = runTool(TOOLS.find((t) => t.name === name)!, args, root);
    return { text: r.content[0]!.text, isError: !!r.isError };
  };
  call("remember", { text: "Use pnpm for installs in this repo" });
  const paths = memoryPaths(root);
  const a = JSON.parse(written(paths.rules)).rules[0].id;
  const [json, md, log] = [paths.rules, paths.rulesmd, join(paths.dir, "log.jsonl")].map(written) as [string, string, string];
  const r = call("remember", { text: `Connect with the pin ${SECRET} from now on`, replaces: [a] });
  assert.ok(r.isError && /DB_PASS/.test(r.text));
  assert.match(call("list_rules", {}).text, new RegExp(a));
  assert.ok(!/superseded/.test(call("list_rules", {}).text));
  assert.equal(written(paths.rules), json);
  assert.equal(written(paths.rulesmd), md);
  assert.equal(written(join(paths.dir, "log.jsonl")).slice(log.length).includes("store-write"), false);
  assert.ok(!written(paths.rules).includes("Connect with"));
  assert.ok(call("remember", { text: "Use yarn for installs in this repo", replaces: [a] }).text.startsWith("remembered"));
  const rules = JSON.parse(written(paths.rules)).rules;
  assert.equal(rules.find((x: any) => x.id === a).status, "superseded");
  assert.equal(rules.find((x: any) => x.id === a).supersededBy, rules.find((x: any) => x.id !== a).id);
});

test("N6: a status-only change to a rule whose old text holds a .env value is not refused", () => {
  const root = project();
  const paths = memoryPaths(root);
  const rule = { id: "r_aaaaaaaa", text: `Connect with the pin ${SECRET} please`, who: "user", when: "2026-01-01T00:00:00.000Z", kind: "decision", scope: {}, status: "active" };
  writeFileSync(paths.rules, JSON.stringify({ version: 1, rules: [rule] }));
  const r = runTool(TOOLS.find((t) => t.name === "update_rule")!, { id: rule.id, status: "retired" }, root);
  assert.ok(!r.isError, r.content[0]!.text);
  const saved = JSON.parse(written(paths.rules)).rules[0];
  assert.equal(saved.status, "retired");
  assert.ok(!written(paths.rules).includes(SECRET));
});

test("N7: a regex is never marked; a new rule with a touched regex is refused, a stored one loses it; ISO dates survive", () => {
  const root = tempProject();
  writeFileSync(join(root, ".env"), "STAGING_TOKEN=main\n");
  const paths = memoryPaths(root);
  mkdirSync(paths.dir, { recursive: true });
  const r = runTool(TOOLS.find((t) => t.name === "remember")!, { text: "Never force push to the main branch here", commands: ["git push.*main"] }, root);
  assert.ok(r.isError, r.content[0]!.text);
  const old = { id: "r_aaaaaaaa", text: "Never force push to the shared branch", who: "user", when: "2026-01-01T00:00:00.000Z", kind: "decision", scope: { commands: ["git push.*main", "git reset"] }, enforce: { mode: "block", match: { commands: ["git push.*main"] } }, status: "active" };
  writeFileSync(paths.rules, JSON.stringify({ version: 1, rules: [old] }));
  const u = runTool(TOOLS.find((t) => t.name === "update_rule")!, { id: old.id, why: "history" }, root);
  assert.ok(!u.isError, u.content[0]!.text);
  const saved = JSON.parse(written(paths.rules)).rules[0];
  assert.deepEqual(saved.scope.commands, ["git reset"]);
  assert.equal(saved.enforce.match, undefined);
  assert.equal(saved.when, old.when);
});
