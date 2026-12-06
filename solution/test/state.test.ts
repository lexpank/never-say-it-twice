import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countCall, readSession, surfacedIn, updateSession } from "../src/state/session.ts";
import { countSurfaced, readStats } from "../src/state/stats.ts";
import { approveMode } from "../src/config.ts";
import { memoryPaths } from "../src/store/paths.ts";
import { tempProject } from "./helpers/project.ts";

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("session state goes to the plugin data folder, never into the project", () => {
  const root = tempProject();
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  withEnv({ CLAUDE_PLUGIN_DATA: data }, () => {
    updateSession(root, "sess-1", (s) => {
      s.surfaced.main = { r_a: 0 };
      s.turn = { signal: "strong", snippet: "from now on", captured: false, broken: [] };
    });
    assert.ok(existsSync(join(data, "sessions", "sess-1.json")));
    assert.equal(existsSync(join(root, ".claude")), false);
    const s = readSession(root, "sess-1");
    assert.deepEqual([...surfacedIn(s, "main")], ["r_a"]);
    assert.equal(s.turn.signal, "strong");
  });
});

test("a new epoch (after compaction) forgets what was surfaced", () => {
  const root = tempProject();
  withEnv({ CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "nsit-data-")) }, () => {
    updateSession(root, "s", (s) => {
      s.surfaced.main = { r_a: 0 };
      s.epoch = 1;
    });
    assert.equal(surfacedIn(readSession(root, "s"), "main").size, 0);
  });
});

test("parallel session updates lose nothing", async () => {
  const root = tempProject();
  const data = mkdtempSync(join(tmpdir(), "nsit-data-"));
  const script = `import { updateSession } from ${JSON.stringify(join(import.meta.dirname, "..", "src", "state", "session.ts"))};
updateSession(process.argv[2], "par", (s) => { (s.surfaced.main ??= {})["r_" + process.argv[3]] = 0; });`;
  const file = join(data, "child.mts");
  writeFileSync(file, script);
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      new Promise<void>((res, rej) => {
        const c = spawn(process.execPath, [file, root, String(i)], { env: { ...process.env, CLAUDE_PLUGIN_DATA: data } });
        c.on("exit", (code) => (code === 0 ? res() : rej(new Error(`child ${i} exited ${code}`))));
      }),
    ),
  );
  withEnv({ CLAUDE_PLUGIN_DATA: data }, () => assert.equal(Object.keys(readSession(root, "par").surfaced.main ?? {}).length, 12));
});

test("stats count surfacings in state/, not in rules.json", () => {
  const root = tempProject();
  countSurfaced(root, ["r_a"]);
  countSurfaced(root, ["r_a"]);
  countSurfaced(root, ["r_a", "r_b"]);
  const s = readStats(root);
  assert.equal(s.r_a!.surfaced, 3);
  assert.equal(s.r_b!.surfaced, 1);
  assert.equal(existsSync(memoryPaths(root).rules), false);
});

test("approve mode: env > project file > plugin option > auto", () => {
  const root = tempProject();
  withEnv({ NSIT_APPROVE_MEMORY_TOOLS: undefined, CLAUDE_PLUGIN_OPTION_AUTO_APPROVE_MEMORY_TOOLS: undefined }, () => {
    assert.equal(approveMode(root), "auto");
    withEnv({ CLAUDE_PLUGIN_OPTION_AUTO_APPROVE_MEMORY_TOOLS: "false" }, () => assert.equal(approveMode(root), "ask"));
    mkdirSync(memoryPaths(root).dir, { recursive: true });
    writeFileSync(join(memoryPaths(root).dir, "config.json"), JSON.stringify({ approveMemoryTools: "ask" }));
    assert.equal(approveMode(root), "ask");
    withEnv({ NSIT_APPROVE_MEMORY_TOOLS: "auto" }, () => assert.equal(approveMode(root), "auto"));
  });
});

test("the two channels keep their own shown-lists; constraints return on the action channel after 25 calls", () => {
  const root = tempProject();
  withEnv({ CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), "nsit-data-")) }, () => {
    updateSession(root, "s", (s) => {
      s.surfaced.main = { r_a: 0 };
      s.acted.main = { r_c: { epoch: 0, call: 0 }, r_d: { epoch: 0, call: 0 } };
    });
    const constraints = new Set(["r_c"]);
    assert.deepEqual([...surfacedIn(readSession(root, "s"), "main", "talk")], ["r_a"]);
    assert.deepEqual([...surfacedIn(readSession(root, "s"), "main", "action", constraints)].sort(), ["r_c", "r_d"]);
    for (let i = 0; i < 25; i++) countCall(root, "s", "main");
    assert.deepEqual([...surfacedIn(readSession(root, "s"), "main", "action", constraints)], ["r_d"]);
  });
});

test("state fallback inside the project creates the memory .gitignore first", () => {
  const root = tempProject();
  withEnv({ CLAUDE_PLUGIN_DATA: undefined }, () => {
    updateSession(root, "s", (s) => void (s.epoch = 1));
    assert.ok(existsSync(memoryPaths(root).gitignore));
  });
  const root2 = tempProject();
  countSurfaced(root2, ["r_a"]);
  assert.match(readFileSync(memoryPaths(root2).gitignore, "utf8"), /state\//);
});
