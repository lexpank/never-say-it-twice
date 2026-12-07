// S21: ranked recall, scope constrains topics, only rendered rules count as seen, overflow is named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load, mutate } from "../src/store/store.ts";
import { readSession, updateSession } from "../src/state/session.ts";
import { namedPaths, select } from "../src/recall/select.ts";
import { mdRules } from "../src/enforce/mdrules.ts";
import { frontPaths } from "../src/curate/claudemd.ts";
import { blockedBy } from "../src/enforce/violations.ts";
import type { Action } from "../src/enforce/match.ts";
import { rule } from "./helpers/project.ts";
import { session } from "./helpers/session.ts";

const add = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: 0 }));
const ctx = (r: { json: any }) => (r.json?.hookSpecificOutput?.additionalContext ?? "") as string;
const seen = (data: string, sid = "s1") => {
  process.env.CLAUDE_PLUGIN_DATA = data; // the in-process read looks where the hooks wrote
  try {
    return Object.keys(Object.values(readSession("", sid).surfaced)[0] ?? {});
  } finally {
    delete process.env.CLAUDE_PLUGIN_DATA;
  }
};

test("S21 a prompt that names another file does not recall a path-scoped rule by a shared topic word", () => {
  const { root, turn } = session();
  mkdirSync(join(root, "src/other"), { recursive: true });
  writeFileSync(join(root, "src/other/a.ts"), "x");
  add(root, rule({ id: "r_co", text: "Checkout totals are in cents", scope: { paths: ["src/checkout/**"], topics: ["checkout"] } }), rule({ id: "r_all", text: "Checkout copy is British English", scope: { topics: ["checkout"] } }));
  const other = ctx(turn("fix the checkout summary in `src/other/a.ts`"));
  assert.doesNotMatch(other, /r_co/);
  assert.match(other, /r_all/, "an unscoped rule keeps topic recall");
  assert.match(ctx(turn("fix the checkout summary")), /r_co/, "no path named: unchanged");
  const again = session("s2");
  add(again.root, rule({ id: "r_co", text: "Checkout totals are in cents", scope: { paths: ["src/checkout/**"], topics: ["checkout"] } }));
  assert.match(ctx(again.turn("fix the checkout summary in `src/other/a.ts` and `src/checkout/x.ts`")), /r_co/, "a named path inside the scope still recalls it");
});

test("S21 ranking: forbidding, then lessons, then path, command, topic; then broken count, then newest", () => {
  const mk = (id: string, over: object = {}) => rule({ id, kind: "preference", scope: { topics: ["deploy"] }, ...over });
  const rs = [
    mk("r_topic_new", { when: "2026-12-05T00:00:00Z" }),
    mk("r_topic_old", { when: "2026-12-01T00:00:00Z" }),
    mk("r_lesson", { kind: "lesson", when: "2026-12-01T00:00:00Z" }),
    mk("r_path", { scope: { paths: ["deploy/**"], topics: ["deploy"] } }),
    mk("r_forbid", { kind: "constraint", text: "Never run `npm publish`", scope: { commands: ["npm publish"], topics: ["deploy"] } }),
  ];
  const ids = (broken?: (id: string) => number) => select(rs, { prompt: "deploy deploy/x.sh", named: ["deploy/x.sh"] }, { limit: 9, broken }).map((m) => m.rule.id);
  assert.deepEqual(ids(), ["r_forbid", "r_lesson", "r_path", "r_topic_new", "r_topic_old"]);
  assert.deepEqual(ids((id) => (id === "r_topic_old" ? 2 : 0)).slice(3), ["r_topic_old", "r_topic_new"], "broken count before recency");
});

const long = (i: number) => `Rule number ${i}: ` + "word ".repeat(120); // ~600 chars: only some fit in the briefing

test("S21 briefing: only the rules that were rendered count as seen, the overflow line names the rest, a resume brings them", () => {
  const { root, data, run } = session();
  add(root, ...Array.from({ length: 8 }, (_, i) => rule({ id: `r_l${i}`, text: long(i), when: `2026-12-0${i + 1}T00:00:00Z` })));
  const first = ctx(run("session-start", { source: "startup" }));
  const shown = [...first.matchAll(/\[(r_l\d)\]/g)].map((m) => m[1]!);
  assert.ok(shown.length >= 3 && shown.length < 8, `some fit: ${shown.length}`);
  assert.ok(!first.includes("…(more omitted)"), "no entry is cut in half");
  const left = ["r_l7", "r_l6", "r_l5", "r_l4", "r_l3", "r_l2", "r_l1", "r_l0"].filter((id) => !shown.includes(id));
  assert.match(first, new RegExp(`\\+${left.length} more rules? apply here \\(${left.slice(0, 6).join(", ")}`));
  assert.deepEqual(seen(data).sort(), [...shown].sort(), "left-out rules are not marked as seen");
  const next = ctx(run("session-start", { source: "resume" }));
  for (const id of left) assert.match(next, new RegExp(`\\[${id}\\]`), `${id} comes back`);
  for (const id of shown) assert.doesNotMatch(next, new RegExp(`\\[${id}\\]`));
});

test("S21 cap reached: rules that forbid something still speak, held rules are named, not marked seen", () => {
  const { root, data, turn, cmd } = session();
  process.env.CLAUDE_PLUGIN_DATA = data;
  add(root, rule({ id: "r_f", text: "Never run npm install here", kind: "constraint", scope: { commands: ["\\bnpm install\\b"] } }), rule({ id: "r_p1", text: "Prefer short commits", scope: { commands: ["\\bnpm install\\b"] } }), rule({ id: "r_p2", text: "Log installs", scope: { commands: ["\\bnpm install\\b"] } }));
  turn();
  updateSession(root, "s1", (s) => void (s.injected.chars = 6000));
  const out = ctx(cmd("npm install").pre);
  assert.match(out, /Never run npm install here/);
  assert.doesNotMatch(out, /Prefer short commits/);
  assert.match(out, /\+2 more rules apply here \(r_p[12], r_p[12]\): list_rules/);
  const acted = readSession(root, "s1").acted;
  assert.deepEqual(Object.keys(Object.values(acted)[0] ?? {}), ["r_f"]);
  delete process.env.CLAUDE_PLUGIN_DATA;
});

test("S21 a long forbidding rule is never dropped for a shorter positive one", () => {
  const { root, data, turn } = session();
  add(root, rule({ id: "r_big", text: "Never run deploy on friday " + "because ".repeat(375), kind: "constraint", when: "2020-01-01T00:00:00Z", scope: { commands: ["\\bdeploy\\b"], topics: ["deploy"] } }), rule({ id: "r_s1", when: "2026-12-01T00:00:00Z", text: "Deploy notes go in the wiki" + " and so on".repeat(100), scope: { topics: ["deploy"] } }));
  const out = ctx(turn("deploy"));
  assert.match(out, /\[r_big\]/);
  assert.doesNotMatch(out, /Deploy notes/);
  assert.match(out, /\+1 more rule applies here \(r_s1\)/);
  assert.deepEqual(seen(data), ["r_big"]);
});

const webRules = (front = '---\npaths:\n  - "web/**"\n---\n', extra = "") => {
  const s = session();
  mkdirSync(join(s.root, ".claude/rules"), { recursive: true });
  writeFileSync(join(s.root, ".claude/rules/web.md"), front + "\n- Never edit `web/legacy.js`\n- Do not use `npm install`\n" + extra);
  writeFileSync(join(s.root, ".claude/rules/all.md"), "- Never edit `vendor/lib.js`\n");
  s.turn();
  return s;
};
// each check has its own session: a rule shown once is not shown again, which would hide a miss
const edited = (file: string) => { const s = webRules(); return s.act("Edit", { file_path: join(s.root, file), old_string: "a", new_string: "b" }).pre; };
const ran = (command: string) => webRules().act("Bash", { command }).pre;

test("S21 a .claude/rules file with paths: reminds only inside its paths; an unscoped rules file applies everywhere", () => {
  assert.match(ctx(edited("web/legacy.js")), /web\/legacy\.js/, "inside web/: the reminder");
  assert.equal(edited("other/legacy.js").json, null, "outside web/: nothing");
  assert.match(ctx(edited("vendor/lib.js")), /vendor\/lib\.js/, "an unscoped file applies to the whole project");
});

test("S21.1 M1 a path line in a paths: file is about its own path, the front matter only gates it", () => {
  assert.equal(edited("web/other.js").json, null, "inside web/ but not the forbidden file");
  const md = mdRules(webRules().root, []);
  const path = md.find((r) => r.text.includes("legacy"))!;
  assert.deepEqual([path.scope.paths, path.scope.within], [["web/legacy.js"], ["web/**"]]);
});

test("S21.1 M2 the reminder and the guard read the same targets: cd web && npm install", () => {
  assert.match(ctx(ran("cd web && npm install")), /npm install/, "bare web after cd");
  assert.match(ctx(ran("npm install web/x")), /npm install/, "a path in web/");
  assert.equal(ran("npm install left-pad").json, null, "no path in web/: the rule does not apply");
});

test("S21 a blocking rule from a paths: rules file denies only inside its paths", () => {
  const { root } = webRules();
  const blocks = mdRules(root, []).map((r) => ({ ...r, enforce: { ...r.enforce, mode: "block" as const } }));
  const denied = (a: Action) => blockedBy(blocks, a).length;
  assert.equal(denied({ tool: "Edit", path: "web/legacy.js", root }), 1);
  assert.equal(denied({ tool: "Edit", path: "legacy.js", root }), 0);
  assert.equal(denied({ tool: "Bash", command: "npm install web/x", root }), 1);
  assert.equal(denied({ tool: "Bash", command: "cd web && npm install", root }), 1, "the guard and the reminder agree");
  assert.equal(denied({ tool: "Bash", command: "npm install", root }), 0);
});

test("S21.1 H1 the folder a command runs in counts: from web/ a bare npm install is inside the scope", () => {
  const { root } = webRules();
  const blocks = mdRules(root, []).map((r) => ({ ...r, enforce: { ...r.enforce, mode: "block" as const } }));
  const denied = (command: string, cwd?: string) => blockedBy(blocks, { tool: "Bash", command, root, cwd }).length;
  assert.equal(denied("npm install", "web"), 1, "cwd web");
  assert.equal(denied("npm install", "web/sub"), 1, "cwd under web");
  assert.equal(denied("npm install", "api"), 0, "cwd elsewhere");
  assert.equal(denied("npm install --prefix web"), 1, "a path word");
  assert.equal(denied("cd web && cd .. && npm install"), 0, "back at the root");
  assert.equal(denied("cd .. && npm install", "web"), 0, "cd .. out of web");
  assert.equal(denied("pushd web && npm install"), 1);
  // through the hook: the payload's cwd
  const s = session();
  mkdirSync(join(s.root, "web"), { recursive: true });
  mkdirSync(join(s.root, ".claude/rules"), { recursive: true });
  writeFileSync(join(s.root, ".claude/rules/web.md"), "---\npaths: web/**\n---\n- Do not use `npm install`\n");
  add(s.root, ...mdRules(s.root, []).map((r) => ({ ...r, enforce: { mode: "block" as const } })));
  const pre = (cwd: string) => s.run("pre-tool-use", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm install" }, cwd, tool_use_id: "t" + cwd.length }).json?.hookSpecificOutput?.permissionDecision;
  assert.equal(pre(join(s.root, "web")), "deny");
  assert.equal(pre(s.root), undefined);
});

test("S21.1 L2 only the segment with the forbidden form (and a cd before it) is looked at", () => {
  const { root } = webRules();
  const blocks = mdRules(root, []).map((r) => ({ ...r, enforce: { ...r.enforce, mode: "block" as const } }));
  const denied = (command: string) => blockedBy(blocks, { tool: "Bash", command, root }).length;
  assert.equal(denied("npm install && cat web/README"), 0, "web/ is named in another segment");
  assert.equal(denied("cat web/README && npm install"), 0);
  assert.equal(denied("npm install web/x && ls"), 1);
  assert.equal(denied("cd web && ls && npm install"), 1, "a cd earlier in the chain");
  assert.ok(!ctx(ran("npm install && cat web/README")).includes("npm install"), "the reminder reads it the same way");
});

test("S21.1 M3 a stored md rule holds where its rules file's paths: say now", () => {
  const { root } = webRules();
  const stored = mdRules(root, []).filter((r) => r.text.includes("npm install")).map((r) => ({ ...r, enforce: { mode: "block" as const } }));
  add(root, ...stored);
  const denies = (command: string) => {
    const all = load(root).rules;
    return blockedBy([...all, ...mdRules(root, all)], { tool: "Bash", command, root }).length;
  };
  assert.deepEqual([denies("npm install web/x"), denies("npm install api/x")], [1, 0]);
  writeFileSync(join(root, ".claude/rules/web.md"), "---\npaths: api/**\n---\n\n- Never edit `web/legacy.js`\n- Do not use `npm install`\n");
  assert.deepEqual([denies("npm install web/x"), denies("npm install api/x")], [0, 1], "the new paths");
  writeFileSync(join(root, ".claude/rules/web.md"), "- Never edit `web/legacy.js`\n- Do not use `npm install`\n");
  assert.equal(denies("npm install"), 1, "paths: removed: the rule holds everywhere");
});

test("S21.1 L3 frontPaths: braces keep their commas, comment lines are skipped, an empty list means everywhere", () => {
  const { root } = session();
  mkdirSync(join(root, ".claude/rules"), { recursive: true });
  const read = (name: string, front: string) => (writeFileSync(join(root, `.claude/rules/${name}.md`), `---\n${front}\n---\n- Never edit \`web/legacy.js\`\n`), frontPaths(root, `.claude/rules/${name}.md`));
  assert.deepEqual(read("a", "paths: src/**/*.{ts,tsx}"), ["src/**/*.{ts,tsx}"]);
  assert.deepEqual(read("b", 'paths: ["src/**/*.{ts,tsx}", "lib/**"]'), ["src/**/*.{ts,tsx}", "lib/**"]);
  assert.deepEqual(read("c", "paths:\n  # web only\n  - web/**\n  - api/**"), ["web/**", "api/**"]);
  assert.deepEqual(read("d", "paths: []"), []);
  writeFileSync(join(root, ".claude/rules/d.md"), "---\npaths: []\n---\n- Do not use `npm publish`\n");
  const d = mdRules(root, []).filter((r) => r.why?.includes("d.md"));
  assert.equal(d.length, 1, "an empty list: the rule is read");
  assert.equal(d[0]!.scope.paths, undefined, "and holds everywhere");
});

test("S21.1 M4 an @mention or an absolute path inside the project names a path like a plain one", () => {
  const { root, turn } = session();
  mkdirSync(join(root, "src/other"), { recursive: true });
  mkdirSync(join(root, "src/checkout"), { recursive: true });
  writeFileSync(join(root, "src/other/a.ts"), "x");
  assert.deepEqual(namedPaths(root, "fix @src/other/a.ts"), ["src/other/a.ts"]);
  assert.deepEqual(namedPaths(root, `fix ${root}/src/other/a.ts`), ["src/other/a.ts"]);
  add(root, rule({ id: "r_co", text: "Checkout totals are in cents", scope: { paths: ["src/checkout/**"], topics: ["checkout"] } }));
  assert.doesNotMatch(ctx(turn("fix the checkout summary in @src/other/a.ts")), /r_co/, "an @mention of another file");
  assert.match(ctx(turn("fix the checkout summary in `@src/checkout/x.ts`")), /r_co/, "an @mention inside the scope");
});

test("S21.1 M5 a new session briefs first the rules the last one left out", () => {
  const { root, run } = session("sA");
  add(root, ...Array.from({ length: 8 }, (_, i) => rule({ id: `r_l${i}`, text: long(i), when: `2026-12-0${i + 1}T00:00:00Z` })));
  const ids = (t: string) => [...t.matchAll(/\[(r_l\d)\]/g)].map((m) => m[1]!);
  const first = ids(ctx(run("session-start", { source: "startup" })));
  const left = ["r_l7", "r_l6", "r_l5", "r_l4", "r_l3", "r_l2", "r_l1", "r_l0"].filter((id) => !first.includes(id));
  const second = ids(ctx(run("session-start", { source: "startup", session_id: "sB" })));
  assert.deepEqual(second.slice(0, 2), left.slice(0, 2), "the held rules come first");
  assert.ok(!second.slice(0, 2).some((id) => first.includes(id)));
});

test("S21.1 L1 a held rule is named once per context, not on every call or prompt", () => {
  const { root, data, turn, cmd, run } = session();
  process.env.CLAUDE_PLUGIN_DATA = data;
  add(root, rule({ id: "r_f", text: "Never run npm install here", kind: "constraint", scope: { commands: ["\\bnpm install\\b"] } }), rule({ id: "r_p1", text: "Prefer short commits", scope: { commands: ["\\bnpm install\\b"] } }), rule({ id: "r_t1", text: "Deploy notes in wiki", scope: { topics: ["deploy"] } }), rule({ id: "r_t2", text: "Deploy only on weekdays", scope: { topics: ["deploy"] } }));
  turn();
  updateSession(root, "s1", (s) => void (s.injected.chars = 6000));
  const calls = [0, 1, 2].map(() => ctx(cmd("npm install").pre));
  assert.match(calls[0]!, /\+1 more rule applies here \(r_p1\)/);
  assert.doesNotMatch(calls[1]! + calls[2]!, /more rule/, "named already");
  const prompts = [0, 1, 2].map(() => ctx(turn("deploy it")));
  assert.match(prompts[0]!, /\+2 more rules apply here/);
  assert.doesNotMatch(prompts[1]! + prompts[2]!, /more rule/);
  run("session-start", { source: "clear" }); // a new context: told again
  updateSession(root, "s1", (s) => void (s.injected.chars = 6000));
  assert.match(ctx(cmd("npm install").pre), /\+1 more rule applies here \(r_p1\)/);
  delete process.env.CLAUDE_PLUGIN_DATA;
});
