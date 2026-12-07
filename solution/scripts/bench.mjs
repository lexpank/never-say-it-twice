// Hook latency: runs scripts/run.sh (launcher + hooks) against three fixtures, sequentially and with 8 parallel
// agents, and prints p50/p95 in ms. Usage: node scripts/bench.mjs [runs=20] [fixture=empty,ordinary,large,huge]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, cpus, platform, release } from "node:os";
import { join } from "node:path";

const RUN = join(import.meta.dirname, "run.sh");
const runs = Number(process.argv[2] ?? 20);
const only = (process.argv[3] ?? "empty,ordinary,large,huge").split(",");
const SPEC = { empty: { rules: 0, md: 0, files: 0 }, ordinary: { rules: 30, md: 100, files: 2_000 }, large: { rules: 500, md: 1_000, files: 20_000 }, huge: { rules: 600, md: 1_000, files: 20_000 } };

function fixture(name) {
  const { rules, md, files } = SPEC[name];
  const root = mkdtempSync(join(tmpdir(), `nsit-bench-${name}-`));
  mkdirSync(join(root, ".git"));
  for (let i = 0; i < files; i++) {
    const d = join(root, "src", `d${i % 200}`);
    if (i < 200) mkdirSync(d, { recursive: true });
    writeFileSync(join(d, `f${i}.ts`), "");
  }
  if (md) writeFileSync(join(root, "CLAUDE.md"), Array.from({ length: md }, (_, i) => (i % 10 === 0 ? `- Never run \`rm -rf build${i}\` here.` : `- Keep module ${i} small and tested; prefer pnpm scripts.`)).join("\n") + "\n");
  if (rules) {
    const list = Array.from({ length: rules }, (_, i) => ({
      id: `r_bench${String(i).padStart(4, "0")}`, text: i % 5 === 0 ? `Do not run npm${i} install` : `Keep module ${i} documented`, who: "user", when: new Date(Date.now() - i * 1000).toISOString(),
      kind: i % 5 === 0 ? "constraint" : "decision", scope: i % 5 === 0 ? { commands: [`\\bnpm${i}\\b`] } : { paths: [`src/d${i % 200}/**`] }, status: "active",
    }));
    // the newest rule blocks "deploy-prod": the deny and grant cases below run against it
    list.unshift({ id: "r_benchblock", text: "Never run deploy-prod", who: "user", when: new Date(Date.now() + 1000).toISOString(), kind: "constraint", scope: { commands: ["\\bdeploy-prod\\b"] }, enforce: { mode: "block" }, status: "active" });
    mkdirSync(join(root, ".claude", "memory"), { recursive: true });
    writeFileSync(join(root, ".claude", "memory", "rules.json"), JSON.stringify({ version: 1, rules: list }));
  }
  return root;
}

function once(event, root, data, payload) {
  return new Promise((resolve) => {
    const t = performance.now();
    const c = spawn(RUN, ["hook", event], { env: { PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_DATA: data }, stdio: ["pipe", "ignore", "ignore"] });
    c.on("close", () => resolve(performance.now() - t));
    c.stdin.end(JSON.stringify({ cwd: root, hook_event_name: event, ...payload }));
  });
}

const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
const HOOKS = {
  SessionStart: (i) => ["session-start", { source: "startup" }],
  UserPromptSubmit: (i) => ["user-prompt-submit", { prompt: "please fix the failing build" }],
  PreToolUse: (i) => ["pre-tool-use", { tool_name: "Bash", tool_input: { command: `npm${i % 7} install && ls src` }, tool_use_id: `u${i}` }],
  "PreToolUse deny": (i) => ["pre-tool-use", { tool_name: "Bash", tool_input: { command: "deploy-prod now" }, tool_use_id: `d${i}` }],
  "PreToolUse grant": (i) => ["pre-tool-use", { tool_name: "Bash", tool_input: { command: "deploy-prod now" }, tool_use_id: `g${i}` }],
  PostToolUse: (i) => ["post-tool-use", { tool_name: "Bash", tool_input: { command: "ls src" }, tool_response: { stdout: "" }, tool_use_id: `u${i}` }],
};

console.log(`machine: ${cpus()[0]?.model} x${cpus().length}, ${platform()} ${release()}, node ${process.version}; ${runs} runs per cell (+3 warm-up)\n`);
console.log("fixture   hook              mode        p50 ms   p95 ms");
for (const name of only) {
  const root = fixture(name);
  const data = mkdtempSync(join(tmpdir(), "nsit-bench-data-"));
  for (const [hook, make] of Object.entries(HOOKS)) {
    const grant = hook === "PreToolUse grant";
    const call = (i, agent) => {
      const [ev, p] = make(i);
      if (grant) { // a fresh pass for exactly this command, written before each call (a pass is used up by one call)
        mkdirSync(join(data, "sessions"), { recursive: true });
        writeFileSync(join(data, "sessions", "bench.json"), JSON.stringify({ epoch: 0, grants: { r_benchblock: { fp: createHash("sha1").update("Bash\ndeploy-prod now").digest("hex"), expires: Date.now() + 60_000, reason: "bench" } } }));
      }
      return once(ev, root, data, { session_id: "bench", agent_id: agent, ...p }); // one session, agents told apart by agent_id: they contend for the same session file
    };
    for (let i = 0; i < 3; i++) await call(i);
    const seq = [];
    for (let i = 0; i < runs; i++) seq.push(await call(i));
    const par = [];
    for (let r = 0; r < Math.ceil(runs / 8) && !grant; r++) par.push(...(await Promise.all(Array.from({ length: 8 }, (_, a) => call(r * 8 + a, `agent${a}`)))));
    for (const [mode, xs] of [["sequential", seq], ["8 parallel", par]].filter(([, xs]) => xs.length)) console.log(`${name.padEnd(9)} ${hook.padEnd(17)} ${mode.padEnd(11)} ${pct(xs, 50).toFixed(0).padStart(6)} ${pct(xs, 95).toFixed(0).padStart(8)}`);
  }
  rmSync(root, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
}
