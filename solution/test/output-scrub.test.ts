// Output is scrubbed too: hook replies and MCP replies never carry a value from .env.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handle, context, type Handler } from "../src/hooks/io.ts";
import { dispatch } from "../src/mcp/server.ts";
import { fakeSecrets } from "./helpers/fake-secrets.ts";
import { tempProject } from "./helpers/project.ts";

test("hook output and MCP replies are scrubbed with the project's .env values", async () => {
  const root = tempProject();
  mkdirSync(join(root, "a/b/c"), { recursive: true });
  writeFileSync(join(root, "a/b/c/.env"), "DB_PASS=Zq9x\n");
  const say: Handler = () => ({ systemMessage: "pin Zq9x ok", ...context("Stop", "again Zq9x") });
  const out = await handle(JSON.stringify({ cwd: root, session_id: "s" }), say);
  assert.ok(out.includes("[secret removed]") && !out.includes("Zq9x"));
  const tool = { name: "echo", description: "", inputSchema: {}, handler: () => ({ content: [{ type: "text", text: "got Zq9x" }] }) };
  const r = dispatch({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo", arguments: {} } }, root, [tool as never]);
  assert.ok(!JSON.stringify(r).includes("Zq9x"));
});

test("P1/N11: a secret that straddles a clip point is scrubbed before the cut; MCP error replies are scrubbed", async () => {
  const { scrubClip } = await import("../src/secrets/scrub.ts");
  const key = fakeSecrets()[2]!.value;
  const out = JSON.stringify(context("Stop", "x".repeat(3_990 - 8) + " " + key));
  assert.ok(!out.includes(key.slice(0, 12)));
  assert.ok(!scrubClip("a ".repeat(40) + key, 90).includes(key.slice(0, 8)));
  const root = tempProject();
  const r = JSON.stringify(dispatch({ jsonrpc: "2.0", id: 1, method: key, params: {} }, root));
  assert.ok(!r.includes(key));
  assert.ok(!JSON.stringify(dispatch({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: key } }, root)).includes(key));
});
