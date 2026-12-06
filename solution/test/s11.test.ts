import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mdRules } from "../src/enforce/mdrules.ts";
import { hits } from "../src/enforce/match.ts";
import { tempProject } from "./helpers/project.ts";
import { runHook } from "./helpers/run.ts";
import { readSession } from "../src/state/session.ts";

const derive = (line: string) => {
  const root = tempProject();
  writeFileSync(join(root, "CLAUDE.md"), `- ${line}\n`);
  return mdRules(root, []);
};
const scope = (line: string) => derive(line).map((r) => r.scope);
const bash = (line: string, command: string) => derive(line).some((r) => hits(r, { tool: "Bash", command, root: "/x" }));
const nre = (w: string) => `(?<![\\w-])${w}(?![\\w-])`;

test("S11 U1 a clause ends at a dash, a colon or a bracket", () => {
  assert.deepEqual(scope("Don't use yarn — we use pnpm"), [{ commands: [nre("yarn")] }]);
  assert.deepEqual(scope("Never use npm - we use pnpm"), [{ commands: [nre("npm")] }]);
  assert.deepEqual(scope("Avoid npm: use pnpm"), [{ commands: [nre("npm")] }]);
  assert.deepEqual(scope("Never `./deploy.sh` (it skips migrations)"), [{ commands: ["\\./deploy\\.sh(?![\\w-])"] }]);
});

test("S11 U2 a program word keeps its subcommand", () => {
  const line = "Don't use npm run build, use make build";
  assert.deepEqual(scope(line), [{ commands: ["(?<![\\w-])npm\\s+run\\s+build(?![\\w-])"] }]);
  assert.ok(bash(line, "npm run build"));
  assert.ok(!bash(line, "npm install"));
  assert.deepEqual(scope("Never npm install in packages/"), [{ commands: ["(?<![\\w-])npm\\s+install(?![\\w-])"] }]);
  assert.deepEqual(scope("Never use npm"), [{ commands: [nre("npm")] }]);
  assert.deepEqual(scope("Don't run jest with --watch"), [{ commands: [nre("jest")] }]);
});

test("S11 U3 a backticked span is a command, a path or nothing", () => {
  assert.deepEqual(scope("Never use `any` in TypeScript"), []);
  assert.deepEqual(scope("Do not import from `src/internal`"), []);
  const line = "Never commit `.env` files";
  assert.deepEqual(scope(line), [{ paths: [".env", ".env.{local,production,development,test,staging,prod,dev}", ".env.*.local"] }]); // the template
  assert.deepEqual(scope("Never add `.env` files"), [{ paths: [".env"] }]); // the generic reading
  assert.ok(bash(line, "git add .env"));
  assert.ok(bash(line, "git commit .env -m x"));
  assert.ok(!bash(line, "cat .env"));
  // committing is not editing: the Edit tool may still touch the file
  const [r] = derive(line);
  assert.ok(!hits(r!, { tool: "Edit", path: ".env" }));
  const [e] = derive("Don't edit `config/prod.yaml`");
  assert.deepEqual(e!.scope, { paths: ["config/prod.yaml"] });
  assert.ok(hits(e!, { tool: "Edit", path: "config/prod.yaml" }));
  assert.deepEqual(scope("Never run `rm -rf`"), [{ commands: ["rm -rf(?![\\w-])"] }]);
});

test("S11 U4 templates for well-known rules", () => {
  const push = "Never push directly to main";
  assert.equal(derive(push).length, 1);
  for (const c of ["git push origin main", "git push -u origin master", "git push origin HEAD:main"]) assert.ok(bash(push, c), c);
  assert.ok(!bash(push, "git push"));
  assert.ok(!bash(push, "git push origin feature/x"));
  const force = "Don't force push";
  for (const c of ["git push -f", "git push --force-with-lease origin x"]) assert.ok(bash(force, c), c);
  assert.ok(!bash(force, "git push origin x"));
  const sudo = "Never use sudo";
  assert.deepEqual(scope(sudo).length, 1);
  assert.ok(bash(sudo, "sudo apt install x"));
  assert.ok(bash(sudo, "FOO=1 sudo ls"));
  assert.ok(!bash(sudo, "echo sudo"));
  const env = "Never commit .env files";
  assert.ok(bash(env, "git add .env.local"));
  assert.ok(!bash(env, "cat .env"));
  assert.deepEqual(scope("Never run migrations against prod"), []);
});

test("S11 U5 a line never bans the program it recommends", () => {
  assert.deepEqual(scope("Don't use yarn — we use pnpm"), [{ commands: [nre("yarn")] }]);
  assert.deepEqual(scope("Use uv, not pip"), [{ commands: [nre("pip")] }]);
  // the net drops a bare recommended program only: "pnpm dlx" is the forbidden form, so it stays
  assert.deepEqual(scope("Use pnpm. Never pnpm dlx"), [{ commands: ["(?<![\\w-])pnpm\\s+dlx(?![\\w-])"] }]);
  assert.ok(!bash("Use pnpm. Never pnpm dlx", "pnpm install"));
});

test("S11 U8 an affirmation exempts only after a question", async () => {
  const { askedQuestion } = await import("../src/hooks/prompt.ts");
  const dir = mkdtempSync(join(tmpdir(), "nsit-tr-"));
  const transcript = (name: string, text: string, tail = "") => {
    const f = join(dir, name);
    const a = (t: unknown) => JSON.stringify({ type: "assistant", message: { content: t } });
    writeFileSync(f, [a([{ type: "text", text }]), a([{ type: "tool_use", name: "Bash" }]), JSON.stringify({ type: "user" }), tail].join("\n"));
    return f;
  };
  assert.equal(askedQuestion(transcript("q", "npm is banned here. Run it anyway?")), true);
  assert.equal(askedQuestion(transcript("q2", "Run it anyway?\n(yes/no)")), true);
  assert.equal(askedQuestion(transcript("s", "I ran npm install. Done.")), false);
  assert.equal(askedQuestion(join(dir, "missing")), false);
  assert.equal(askedQuestion(undefined), false);
  assert.equal(askedQuestion(transcript("bad", "Ok?", "{not json")), true);
});

test("S11 U9a a project without a memory folder memoizes the CLAUDE.md scan in the plugin data folder", () => {
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const old = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = data;
  try {
    const root = tempProject();
    writeFileSync(join(root, "CLAUDE.md"), "- Never use npm; use pnpm.\n");
    const first = mdRules(root, []);
    const memo = readdirSync(data).filter((f) => f.startsWith("curate-"));
    assert.equal(memo.length, 1);
    assert.equal(existsSync(join(root, ".claude")), false);
    assert.deepEqual(JSON.parse(readFileSync(join(data, memo[0]!), "utf8")).md, first);
    assert.deepEqual(mdRules(root, []), first);
  } finally {
    if (old === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = old;
  }
});

test("S11 U9b PostToolUse still notes what ran when PreToolUse found nothing to count", () => {
  const root = tempProject();
  writeFileSync(join(root, "CLAUDE.md"), "- Never use npm; use pnpm.\n");
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const old = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = data; // for readSession below
  after(() => (old === undefined ? delete process.env.CLAUDE_PLUGIN_DATA : (process.env.CLAUDE_PLUGIN_DATA = old)));
  const run = (event: string, p: Record<string, unknown>) => runHook(event, { session_id: "q", cwd: root, ...p }, root, { CLAUDE_PLUGIN_DATA: data });
  run("user-prompt-submit", { prompt: "go" });
  const e = { tool_use_id: "t1", tool_name: "Bash", tool_input: { command: "ls" } };
  run("pre-tool-use", { hook_event_name: "PreToolUse", ...e });
  assert.deepEqual(readSession(root, "q").pending["t1"]?.ran, []);
  run("post-tool-use", { hook_event_name: "PostToolUse", tool_response: { stdout: "ok" }, ...e });
  assert.equal(readSession(root, "q").pending["t1"], undefined);
  // a hit PreToolUse had not shown yet: kept for a correction, not counted
  const n = { tool_use_id: "t2", tool_name: "Bash", tool_input: { command: "npm i" } };
  run("pre-tool-use", { hook_event_name: "PreToolUse", ...n });
  assert.equal(readSession(root, "q").pending["t2"]?.ran?.length, 1);
});

test("S11 U10 no anchor from a name that only a forbid clause holds", async () => {
  const { deriveAnchors } = await import("../src/lifecycle/anchors.ts");
  const root = tempProject();
  writeFileSync(join(root, "deploy.sh"), "");
  writeFileSync(join(root, "build.sh"), "");
  assert.deepEqual(deriveAnchors(root, "Never ./deploy.sh by hand", undefined), []);
  assert.deepEqual(deriveAnchors(root, "Use build.sh, never deploy.sh", undefined), ["build.sh"]);
  assert.deepEqual(deriveAnchors(root, "Never ./deploy.sh by hand", undefined, ["deploy.sh"]), ["deploy.sh"]);
});

test("S11 U10 an imperative placement rule is strong", async () => {
  const { detect } = await import("../src/capture/phrases.ts");
  assert.equal(detect("Put new components in src/components/"), "strong");
  assert.notEqual(detect("put it in the fridge"), "strong");
});
