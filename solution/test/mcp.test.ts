import { test } from "node:test";
import assert from "node:assert/strict";
import { mutate } from "../src/store/store.ts";
import { rule, tempProject } from "./helpers/project.ts";
import { mcpClient } from "./helpers/run.ts";

test("MCP session: initialize, list tools, call list_rules", async () => {
  const p = tempProject();
  mutate(p, (rules) => ({
    rules: [
      ...rules,
      rule({ id: "r_one", text: "Leave src/pages/checkout alone until the redesign merges", why: "redesign rewrites it", scope: { paths: ["src/pages/checkout/**"] } }),
      rule({ id: "r_two", text: "Old rule", status: "superseded" }),
    ],
    value: null,
  }));
  const c = mcpClient(p);
  const init = await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  assert.equal(init.result.serverInfo.name, "never-say-it-twice");
  assert.ok(init.result.capabilities.tools);
  const ins = init.result.instructions as string;
  assert.ok(ins.length <= 600 && /remember/.test(ins) && /list_rules/.test(ins) && /secret/.test(ins), "server instructions tell Claude when to capture");
  c.notify("notifications/initialized");

  const list = await c.request("tools/list");
  assert.ok(list.result.tools.some((t: { name: string }) => t.name === "list_rules"));

  const active = await c.request("tools/call", { name: "list_rules", arguments: {} });
  const t = active.result.content[0].text as string;
  assert.match(t, /\[r_one\] Leave src\/pages\/checkout alone/);
  assert.match(t, /why: redesign rewrites it/);
  assert.doesNotMatch(t, /Old rule/);

  const all = await c.request("tools/call", { name: "list_rules", arguments: { status: "all" } });
  assert.match(all.result.content[0].text, /Old rule.*superseded/);

  const scoped = await c.request("tools/call", { name: "list_rules", arguments: { path: "src/lib/x.ts" } });
  assert.match(scoped.result.content[0].text, /No matching rules/);

  const bad = await c.request("tools/call", { name: "nope", arguments: {} });
  assert.equal(bad.error.code, -32602);

  const unknown = await c.request("resources/list");
  assert.equal(unknown.error.code, -32601);

  assert.equal((await c.request("ping")).result && true, true);
  assert.equal(await c.close(), 0);
});

test("MCP: a garbage line gets a parse error, server keeps going", async () => {
  const p = tempProject();
  const c = mcpClient(p);
  c.raw("{oops");
  const pong = await c.request("ping");
  assert.deepEqual(pong.result, {});
  await c.close();
});

test("MCP: notifications get no response; unknown protocol versions get ours", async () => {
  const p = tempProject();
  const c = mcpClient(p);
  const init = await c.request("initialize", { protocolVersion: "2099-01-01", capabilities: {} });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  c.notify("notifications/initialized");
  c.notify("notifications/something-new");
  const pong = await c.request("ping");
  assert.equal(pong.id, 2);
  assert.equal(c.received.length, 2, "only initialize and ping were answered");
  await c.close();
});
