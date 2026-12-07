import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sweep } from "../src/lifecycle/sweep.ts";
import { load, mutate } from "../src/store/store.ts";
import { rule } from "./helpers/project.ts";
import { git, tempRepo, write } from "./helpers/repo.ts";

const put = (root: string, ...rs: ReturnType<typeof rule>[]) => mutate(root, (rules) => ({ rules: [...rules, ...rs], value: null }));
const get = (root: string, id: string) => load(root).rules.find((r) => r.id === id)!;
const gone = (id: string, path: string) => rule({ id, expires: { type: "until-file-gone", path } });

test("E1: a deleted tracked match (unstaged or staged) expires a wildcard; an untracked existing match keeps it", () => {
  for (const staged of [false, true]) {
    const d = tempRepo();
    write(d, "gen/a.ts");
    git(d, "add", "."), git(d, "commit", "-q", "-m", "gen");
    put(d, gone("r_g", "gen/*.ts"));
    rmSync(join(d, "gen/a.ts"));
    if (staged) git(d, "rm", "-q", "--cached", "gen/a.ts");
    sweep(d);
    assert.equal(get(d, "r_g").status, "expired", `staged=${staged}`);
  }
  const d = tempRepo();
  write(d, "gen/a.ts");
  git(d, "add", "."), git(d, "commit", "-q", "-m", "gen");
  put(d, gone("r_g", "gen/*.ts"));
  rmSync(join(d, "gen/a.ts"));
  write(d, "gen/b.ts");
  sweep(d);
  assert.equal(get(d, "r_g").status, "active");
});

test("E2: an incomplete listing (depth bound, unreadable folder, git timeout) keeps the rule; a match in the readable part keeps it too", (t) => {
  const d = tempRepo();
  write(d, "a/b/c/d/e/f/g/h/deep.gen");
  put(d, gone("r_deep", "**/*.gen"), gone("r_none", "src/z/**"));
  rmSync(join(d, ".git"), { recursive: true });
  sweep(d);
  assert.equal(get(d, "r_deep").status, "active", "beyond depth 6");
  assert.equal(get(d, "r_none").status, "active", "the bounded walk is not complete");
  if (process.getuid?.() !== 0) {
    const u = tempRepo();
    mkdirSync(join(u, "locked"));
    write(u, "ok/a.txt");
    chmodSync(join(u, "locked"), 0);
    t.after(() => chmodSync(join(u, "locked"), 0o755));
    put(u, gone("r_a", "**/*.gen"), gone("r_b", "ok/*.txt"));
    rmSync(join(u, ".git"), { recursive: true });
    sweep(u);
    assert.equal(get(u, "r_a").status, "active", "unreadable folder");
    assert.equal(get(u, "r_b").status, "active", "a match in the readable part");
  }
  const g = tempRepo();
  put(g, gone("r_g", "nothing/*.x"));
  sweep(g, { budgetMs: 1 });
  assert.equal(get(g, "r_g").status, "active", "git out of budget");
});
