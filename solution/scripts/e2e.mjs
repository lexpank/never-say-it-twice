#!/usr/bin/env node
// End-to-end run of the plugin the way Claude Code launches it: a COPY of the plugin in a folder with spaces and a quote,
// hooks and the MCP server started exactly as hooks/hooks.json and .mcp.json say (command + args, no shell), in a scratch
// project whose path also has spaces and a quote. save a rule -> break it -> blocked -> allow_once asks -> approved -> check.
// Needs `npm run build` first. Usage: node scripts/e2e.mjs
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const src = join(import.meta.dirname, "..");
const base = mkdtempSync(join(tmpdir(), "nsit e2e "));
const root = join(base, `plug in it's "x"`); // CLAUDE_PLUGIN_ROOT
const project = join(base, `my proj it's "y"`);
const data = join(base, "plugin data");
for (const d of ["scripts", "dist", "hooks"]) cpSync(join(src, d), join(root, d), { recursive: true });
cpSync(join(src, ".mcp.json"), join(root, ".mcp.json"));
mkdirSync(project);
assert.equal(spawnSync("git", ["init", "-q"], { cwd: project }).status, 0);

const env = { ...process.env, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: project };
const sub = (s) => s.replaceAll("${CLAUDE_PLUGIN_ROOT}", root);
const hooks = JSON.parse(readFileSync(join(root, "hooks", "hooks.json"), "utf8")).hooks;
const mcpCfg = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8")).mcpServers.memory;
const OWN = "mcp__plugin_never-say-it-twice_memory__";
let n = 0;

/** Every hook entry for the event whose matcher fits the tool, spawned the way Claude Code does (no shell). */
function hook(event, tool, p = {}) {
  const payload = { session_id: "e2e", cwd: project, hook_event_name: event, ...(tool ? { tool_use_id: `t${++n}`, tool_name: tool } : {}), ...p };
  let out;
  for (const g of hooks[event] ?? []) {
    if (g.matcher && !new RegExp(g.matcher).test(tool ?? "")) continue;
    for (const h of g.hooks) {
      const r = spawnSync(sub(h.command), (h.args ?? []).map(sub), { cwd: project, env, input: JSON.stringify(payload), encoding: "utf8", timeout: 15_000 });
      assert.equal(r.error, undefined, String(r.error));
      assert.equal(r.status, 0, r.stderr);
      if (r.stdout.trim()) out = JSON.parse(r.stdout);
    }
  }
  return out?.hookSpecificOutput;
}

const child = spawn(sub(mcpCfg.command), mcpCfg.args.map(sub), { cwd: project, env, stdio: ["pipe", "pipe", "inherit"] });
const killer = setTimeout(() => child.kill(), 60_000);
let buf = "", id = 0;
const waiting = new Map();
child.stdout.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\n")) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    waiting.get(m.id)?.(m);
  }
});
const rpc = (method, params) => new Promise((res) => (waiting.set(++id, res), child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")));
/** An MCP tool as Claude Code runs it: PreToolUse hook, the call (only if not denied), PostToolUse hook. */
async function tool(name, args) {
  const pre = hook("PreToolUse", OWN + name, { tool_input: args });
  if (pre?.permissionDecision === "deny") return { pre, text: "" };
  const r = await rpc("tools/call", { name, arguments: args });
  assert.equal(r.error, undefined, JSON.stringify(r.error));
  const text = r.result.content[0].text;
  // Claude Code would show the user the "ask" prompt; here the user approves, so PostToolUse follows.
  hook("PostToolUse", OWN + name, { tool_use_id: `t${n}`, tool_input: args, tool_response: r.result.content });
  return { pre, text };
}
const bash = (command) => hook("PreToolUse", "Bash", { tool_input: { command } })?.permissionDecision;

try {
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const tools = (await rpc("tools/list")).result.tools.map((t) => t.name);
  for (const t of ["remember", "allow_once", "propose_check", "check_rules"]) assert.ok(tools.includes(t), `tool ${t}`);

  hook("SessionStart", null, { source: "startup" });
  const saved = await tool("remember", { text: "Use pnpm, not npm", why: "team standard", commands: ["\\bnpm\\b"], enforce: { mode: "block" } });
  const ruleId = /\[?(r_[a-z0-9]+)/.exec(saved.text)?.[1];
  assert.ok(ruleId, saved.text);
  console.log("saved", saved.text);

  assert.equal(bash("pnpm install"), undefined, "the allowed form passes");
  assert.equal(bash("npm install lodash"), "deny", "breaking the rule is blocked");
  const ask = await tool("allow_once", { rule_id: ruleId, reason: "the user said so" });
  assert.equal(ask.pre?.permissionDecision, "ask", "allow_once asks for approval");
  assert.equal(bash("npm install lodash"), undefined, "the approved action passes once");
  assert.equal(bash("npm install lodash"), "deny", "and is blocked again");

  const check = await tool("propose_check", { rule_id: ruleId });
  assert.match(check.text, /preinstall|package/, check.text);
  assert.match((await tool("check_rules", {})).text, /Checked \d+ rules/);
  console.log("e2e ok (plugin in", root + ")");
} finally {
  clearTimeout(killer);
  child.kill();
  rmSync(base, { recursive: true, force: true });
}
