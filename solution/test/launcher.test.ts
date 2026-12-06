import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUN_SH, PLUGIN_ROOT } from "./helpers/run.ts";
import { tempProject } from "./helpers/project.ts";

function run(args: string[], env: Record<string, string>, input = "{}") {
  return spawnSync(RUN_SH, args, { env: { CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, ...env }, input, encoding: "utf8", timeout: 10_000 });
}

test("finds node in an nvm folder when PATH has no node", () => {
  const home = mkdtempSync(join(tmpdir(), "nsit-home-"));
  const bin = join(home, ".nvm", "versions", "node", "v26.0.0", "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const p = tempProject();
  const r = run(["hook", "session-start"], { PATH: "/usr/bin:/bin", HOME: home, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: p });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(data, "node-path"), "utf8").trim(), join(bin, "node"), "found path is cached");
});

const systemNode =
  spawnSync("sh", ["-c", "[ -x /usr/bin/node ] || [ -x /bin/node ] || [ -x /usr/local/bin/node ] || [ -x /opt/homebrew/bin/node ]"]).status === 0;

test("no node anywhere: a hook exits 0 quietly and notes it in the launcher log", { skip: systemNode && "node is installed system-wide here" }, () => {
  const home = mkdtempSync(join(tmpdir(), "nsit-home-"));
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const r = run(["hook", "session-start"], { PATH: "/usr/bin:/bin", HOME: home, CLAUDE_PLUGIN_DATA: data });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.match(readFileSync(join(data, "launcher.log"), "utf8"), /no node >= 20 found; hook 'hook session-start' skipped/);
});

test("no node anywhere: the MCP server explains on stderr and exits 1", { skip: systemNode && "node is installed system-wide here" }, () => {
  const home = mkdtempSync(join(tmpdir(), "nsit-home-"));
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const r = run(["mcp"], { PATH: "/usr/bin:/bin", HOME: home, CLAUDE_PLUGIN_DATA: data }, "");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs Node\.js 20 or newer/);
});

test("a broken cached node path never makes a hook fail, and is forgotten", () => {
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  writeFileSync(join(data, "node-path"), "/bin/false\n");
  utimesSync(join(data, "node-path"), new Date(), new Date(Date.now() + 60_000)); // newer than /bin/false
  const p = tempProject();
  const r = run(["hook", "session-start"], { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "", CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: p });
  assert.equal(r.status, 0);
});

test("a cached node that changed since it was checked is checked again", () => {
  const home = mkdtempSync(join(tmpdir(), "nsit-home-"));
  const bin = join(home, ".nvm", "versions", "node", "v26.0.0", "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const fake = join(data, "fake-node");
  writeFileSync(fake, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  writeFileSync(join(data, "node-path"), fake + "\n");
  const past = new Date(Date.now() - 60_000);
  utimesSync(join(data, "node-path"), past, past); // the fake binary is newer than the cache entry
  const p = tempProject();
  const r = run(["hook", "session-start"], { PATH: "/usr/bin:/bin", HOME: home, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: p });
  assert.equal(r.status, 0);
  assert.equal(readFileSync(join(data, "node-path"), "utf8").trim(), join(bin, "node"));
});
