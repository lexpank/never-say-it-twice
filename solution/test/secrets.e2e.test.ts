// S15 end to end: plant secrets of every awkward kind in a project, drive the real CLI (hooks and MCP over stdio),
// then check that no planted value is in any file the plugin wrote or in anything it printed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpDir } from "./helpers/tmp.ts";
import { allBytes, tempProject } from "./helpers/project.ts";
import { mcpClient, runHook } from "./helpers/run.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";

const TOK = fakeSecrets().find((s) => s.kind === "github classic")!.value;

test("no planted secret survives in .claude/, the plugin data folder, or any output", async () => {
  const p = tempProject();
  const data = tmpDir("nsit-data-");
  const planted = { short: "Zq9x", digits: "48213", quoted: "q-uo7ed", exp: "ex9ort", colon: "co1on", ml1: "mlAAA7", ml2: "mlBBB8", envrc: "rc4val", proc: "pr0cEnv9", blob: "bL0b-9xK2mQ7zWv" };
  mkdirSync(join(p, "a/b/c"), { recursive: true });
  writeFileSync(join(p, ".env"), `DB_PASS=${planted.digits}\nRANDOM_BLOB=${planted.blob}\nQ_SECRET="${planted.quoted}"\n`);
  writeFileSync(join(p, "a/b/c/.env"), `SHORT_PASS=${planted.short}\nexport EXP_TOKEN=${planted.exp}\nCOLON_KEY: ${planted.colon}\nML_SECRET="${planted.ml1}\n${planted.ml2}"\n`);
  writeFileSync(join(p, ".envrc"), `export RC_AUTH=${planted.envrc}\n`);
  const values = [...Object.values(planted).filter((v) => v !== planted.proc), planted.proc, TOK];
  const env = { CLAUDE_PLUGIN_DATA: data, API_TOKEN: planted.proc };
  const out: string[] = [];
  const hook = (event: string, payload: Record<string, unknown>) => {
    const r = runHook(event, { session_id: "s1", cwd: p, ...payload }, p, env);
    out.push(r.stdout, r.stderr);
    return r;
  };
  const sv = values.join(" ");

  hook("session-start", { hook_event_name: "SessionStart", source: "startup" });
  hook("user-prompt-submit", { prompt: `from now on the password is ${sv}` });
  hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: `curl -u me:${planted.short} https://x.test/${planted.digits} ${TOK}` } });
  hook("post-tool-use", { tool_name: "Bash", tool_input: { command: `echo ${sv}` }, tool_response: { stdout: sv, stderr: "", interrupted: false } });
  const bad = `./deploy.sh ${sv}`;
  hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: bad } });
  hook("post-tool-use-failure", { tool_name: "Bash", tool_input: { command: bad }, error: `Exit code 1\nError: denied for ${sv}`, is_interrupt: false });
  hook("pre-tool-use", { tool_name: "Edit", tool_input: { file_path: join(p, "src", planted.short, `${planted.digits}.ts`) } });
  hook("post-tool-use", { tool_name: "Edit", tool_input: { file_path: join(p, "src", planted.short, `${planted.digits}.ts`) }, tool_response: {} });
  writeFileSync(join(p, "CLAUDE.md"), `# Notes\n- Always log in with the pin ${planted.short} when testing the staging login flow\n- Use pnpm for installs in this repository\n`);

  const c = mcpClient(p, env);
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await c.request("tools/call", { name, arguments: args });
    out.push(JSON.stringify(r));
    return r;
  };
  await call("remember", { text: `Connect to the staging db with password ${planted.short} from now on` });
  await call("remember", { text: "Never run npm publish from this repository", why: `see ${sv}`, enforce: { mode: "block" } });
  await call("remember", { text: "Use $DB_PASS for the staging database login", why: "env var" });
  await call("list_rules", {});
  const file = join(p, ".claude/memory/rules.json");
  const stored = JSON.parse(readFileSync(file, "utf8"));
  const id = stored.rules[0].id;
  await call("update_rule", { id, why: `because ${sv}` });
  stored.rules.push({ id: `bad ${planted.short}`, when: planted.digits, status: "zz", who: planted.exp, text: "" });
  writeFileSync(file, JSON.stringify(stored));
  await call("remember", { text: "Prefer small commits in this repository always" });
  await call("allow_once", { rule_id: id, reason: `ok ${sv}` });
  await call("check_rules", {});
  await call("curate", {});
  hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: `npm publish --token ${planted.short}` } });
  hook("post-tool-use", { tool_name: "Bash", tool_input: { command: `npm publish ${sv}` }, tool_response: { stdout: "", stderr: "", interrupted: false } });
  hook("stop", { stop_hook_active: false });
  await c.close();

  const everything = [allBytes(join(p, ".claude")), allBytes(data), out.join("\n")].join("\n");
  for (const [k, v] of Object.entries({ ...planted, token: TOK })) assert.ok(!everything.includes(v), `${k} survived`);
  assert.ok(everything.includes("[secret removed]"), "scrubbing ran");
  // the one hand-written rule that does not mention a value is still there
  assert.match(readFileSync(file, "utf8"), /Prefer small commits/);
});

test("output teeth: a hand-edited valid rule holding a planted value is never printed", async () => {
  const p = tempProject();
  const v = "hE4ndEd7";
  writeFileSync(join(p, ".env"), `STAGING_PASS=${v}\n`);
  mkdirSync(join(p, ".claude/memory"), { recursive: true });
  const rule = { id: "r_hand2222", text: `Never run npm publish from here, the login pin is ${v}`, why: `pin ${v}`, who: "user", when: "2026-01-01T00:00:00.000Z", kind: "constraint", scope: { commands: ["npm\\s+publish"] }, enforce: { mode: "block", match: { commands: ["npm\\s+publish"] } }, status: "active" };
  writeFileSync(join(p, ".claude/memory/rules.json"), JSON.stringify({ version: 1, rules: [rule] }));
  const out: string[] = [];
  const env = { CLAUDE_PLUGIN_DATA: tmpDir("nsit-data-") };
  const hook = (event: string, payload: Record<string, unknown>) => out.push(runHook(event, { session_id: "s2", cwd: p, ...payload }, p, env).stdout);
  hook("session-start", { hook_event_name: "SessionStart", source: "startup" });
  hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: "npm publish" } });
  const c = mcpClient(p, env);
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  out.push(JSON.stringify(await c.request("tools/call", { name: "list_rules", arguments: {} })));
  await c.close();
  const all = out.join("\n");
  assert.ok(all.includes("npm publish") && all.includes("[secret removed]"), "the rule was shown, redacted");
  assert.ok(!all.includes(v), "planted value printed");
});
