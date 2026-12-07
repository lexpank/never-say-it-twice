import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, runTool } from "../src/mcp/tools.ts";
import { sweep } from "../src/lifecycle/sweep.ts";
import { load, mutate } from "../src/store/store.ts";
import { readLife } from "../src/store/lifestate.ts";
import { rule } from "./helpers/project.ts";
import { branchWithCommit, git, tempRepo, write } from "./helpers/repo.ts";

const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const get = (root: string, id: string) => load(root).rules.find((r) => r.id === id)!;
const gone = (id: string, path: string) => rule({ id, expires: { type: "until-file-gone", path } });
const call = (d: string, args: Record<string, unknown>) => runTool(TOOLS.find((t) => t.name === "update_rule")!, args, d).content[0]!.text;

/** A frozen branch rule whose branch was seen and then deleted unmerged: an ambiguous merge. */
function lostRule(): string {
  const d = tempRepo();
  put(d, rule({ id: "r_m", text: "Do not touch checkout/ until feature/x is merged", expires: { type: "until-merged", branch: "feature/x", base: git(d, "rev-parse", "main") } }));
  branchWithCommit(d, "feature/x");
  sweep(d);
  git(d, "branch", "-D", "feature/x");
  return d;
}

test("X1: merged: true takes no other change; expires manual is refused like null; nothing is written", () => {
  for (const extra of [{ expires: null }, { expires: { type: "manual" } }, { expires: { type: "date", at: "2099-01-01" } }, { text: "Never touch checkout/ ever" }, { status: "retired" }]) {
    const d = lostRule();
    const before = JSON.stringify(get(d, "r_m"));
    assert.match(call(d, { id: "r_m", merged: true, ...extra }), /takes no other change/);
    assert.equal(JSON.stringify(get(d, "r_m")), before);
  }
  const d = lostRule();
  const before = JSON.stringify(get(d, "r_m"));
  assert.match(call(d, { id: "r_m", expires: { type: "manual" } }), /Not changed/);
  assert.equal(JSON.stringify(get(d, "r_m")), before);
  call(d, { id: "r_m", merged: true });
  assert.equal(get(d, "r_m").status, "expired");
});

test("X4: a non-ASCII file name still counts as there (tracked or not)", () => {
  for (const tracked of [true, false]) {
    const d = tempRepo();
    write(d, "gen/ä.ts");
    if (tracked) git(d, "add", "."), git(d, "commit", "-q", "-m", "x");
    put(d, gone("r_u", "gen/*.ts"));
    sweep(d);
    assert.equal(get(d, "r_u").status, "active", `tracked=${tracked}`);
  }
});

test("X3: an existing gitignored file keeps the rule; a gone one still expires it", () => {
  const d = tempRepo();
  write(d, ".gitignore", "dist/\n");
  write(d, "dist/app.js");
  git(d, "add", "."), git(d, "commit", "-q", "-m", "x");
  put(d, gone("r_i", "dist/*.js"), gone("r_i2", "dist/**"), gone("r_n", "nothing/*.js"));
  sweep(d);
  assert.deepEqual(["r_i", "r_i2", "r_n"].map((i) => get(d, i).status), ["active", "active", "expired"]);
  rmSync(join(d, "dist"), { recursive: true });
  sweep(d);
  assert.equal(get(d, "r_i").status, "expired");
});

test("X2/X5: a symlinked folder or a submodule under the glob is unknown, not gone (git and no git)", () => {
  for (const nogit of [false, true]) {
    const d = tempRepo();
    write(d, "real/gen/a.ts");
    symlinkSync("real/gen", join(d, "gen"));
    git(d, "add", "."), git(d, "commit", "-q", "-m", "x");
    if (nogit) rmSync(join(d, ".git"), { recursive: true });
    put(d, gone("r_s", "gen/*.ts"), gone("r_z", "real/zzz/*.ts"));
    sweep(d);
    assert.equal(get(d, "r_s").status, "active", `nogit=${nogit}`);
    assert.equal(get(d, "r_z").status, "expired", `nogit=${nogit}`);
  }
  const sub = tempRepo();
  write(sub, "lib/x.ts"), git(sub, "add", "."), git(sub, "commit", "-q", "-m", "s");
  const d = tempRepo();
  git(d, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor");
  git(d, "commit", "-q", "-m", "sub");
  put(d, gone("r_sub", "vendor/lib/*.ts"));
  sweep(d);
  assert.equal(get(d, "r_sub").status, "active");
});

test("X7: files listed but not checked out (sparse checkout) do not expire the rule", () => {
  const d = tempRepo();
  write(d, "big/a.ts"), write(d, "src/b.ts"), git(d, "add", "."), git(d, "commit", "-q", "-m", "x");
  git(d, "sparse-checkout", "set", "src");
  put(d, gone("r_sp", "big/*.ts"), gone("r_ok", "nothing/*.ts"));
  sweep(d);
  assert.deepEqual(["r_sp", "r_ok"].map((i) => get(d, i).status), ["active", "expired"]);
});

test("X6: a stale flag cleared while the sweep runs stays cleared; the sweep's own flags are still written", () => {
  const d = tempRepo();
  write(d, "src/b.ts"), git(d, "add", "."), git(d, "commit", "-q", "-m", "b");
  put(d, rule({ id: "r_s", anchors: ["src/b.ts", "src/a"] }));
  rmSync(join(d, "src/b.ts"));
  sweep(d);
  assert.ok(readLife(d).stale["r_s"]);
  put(d, rule({ id: "r_n", anchors: ["src/b.ts"] }));
  sweep(d, { beforeCommit: () => void call(d, { id: "r_s", status: "active" }) });
  assert.equal(readLife(d).stale["r_s"], undefined);
  assert.ok(readLife(d).stale["r_n"]);
});

test("X8/X9: an unreadable parent is unknown (anchor stays fresh); a path outside the project never expires", (t) => {
  const d = tempRepo();
  write(d, "lock/f.txt");
  chmodSync(join(d, "lock"), 0);
  t.after(() => chmodSync(join(d, "lock"), 0o755));
  put(d, gone("r_ea", "lock/f.txt"), rule({ id: "r_anc", anchors: ["lock/f.txt"] }), gone("r_up", "../nonexist"), gone("r_upw", "../*/package.json"), gone("r_in", "nonexist.txt"));
  sweep(d);
  assert.equal(readLife(d).stale["r_anc"], undefined);
  assert.deepEqual(["r_ea", "r_up", "r_upw", "r_in"].map((i) => get(d, i).status), process.getuid?.() === 0 ? ["expired", "active", "active", "expired"] : ["active", "active", "active", "expired"]);
});
