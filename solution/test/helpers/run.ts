// Run the built plugin the way Claude Code does: through scripts/run.sh, with the hook JSON on stdin.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { after } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const PLUGIN_ROOT = join(import.meta.dirname, "..", "..");
export const RUN_SH = join(PLUGIN_ROOT, "scripts", "run.sh");

export function pluginEnv(project: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: process.env.HOME ?? "",
    CLAUDE_PROJECT_DIR: project,
    CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT,
    CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "nsit-data-")),
    ...extra,
  };
}

export type HookRun = { code: number | null; stdout: string; stderr: string; json: any };

export function runHook(event: string, payload: unknown, project: string, extraEnv: Record<string, string> = {}): HookRun {
  const r = spawnSync(RUN_SH, ["hook", event], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    env: pluginEnv(project, extraEnv),
    encoding: "utf8",
    timeout: 10_000,
  });
  let json: unknown = null;
  try {
    json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  } catch {
    json = undefined;
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

// MCP servers still running when a test file ends (e.g. after a failed assertion) are killed,
// so a failure can't hang the test run.
const live = new Set<ChildProcess>();
after(() => {
  for (const c of live) c.kill();
});

/** Start the MCP server and talk JSON-RPC to it. */
export function mcpClient(project: string) {
  const child = spawn(RUN_SH, ["mcp"], { env: pluginEnv(project), stdio: ["pipe", "pipe", "pipe"] });
  live.add(child);
  child.on("exit", () => live.delete(child));
  let buf = "";
  const received: any[] = [];
  const waiting = new Map<number, (v: any) => void>();
  child.stdout.on("data", (d) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      received.push(msg);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  let next = 1;
  return {
    received,
    request(method: string, params?: unknown): Promise<any> {
      const id = next++;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      return new Promise((resolve, reject) => {
        waiting.set(id, resolve);
        setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 5_000).unref();
      });
    },
    notify(method: string, params?: unknown) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    },
    raw(line: string) {
      child.stdin.write(line + "\n");
    },
    close(): Promise<number | null> {
      child.stdin.end();
      return new Promise((r) => child.on("exit", (code) => r(code)));
    },
  };
}
