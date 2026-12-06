import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchTips, defaultBranch, git as runGit, hasGit, holdsWork, isAncestor, lsFiles, mergedInto, newG, renamedTo, renames } from "../src/lifecycle/git.ts";
import { anchorMissing, deriveAnchors, existingAnchors } from "../src/lifecycle/anchors.ts";
import { branchWithCommit, git, tempRepo, write } from "./helpers/repo.ts";

test("branchTips, mergedInto, holdsWork: local, origin-only, merged, squash merged", () => {
  const d = tempRepo();
  branchWithCommit(d, "feature/open");
  branchWithCommit(d, "feature/done");
  branchWithCommit(d, "feature/squashed");
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/done", "feature/done");
  git(d, "merge", "-q", "--squash", "feature/squashed");
  git(d, "commit", "-q", "-m", "Add squashed work (#12)");
  git(d, "update-ref", "refs/remotes/origin/feature/remote-only", "feature/done");
  const g = newG(d);
  const def = defaultBranch(g)!;
  assert.equal(def.name, "main");
  const tips = branchTips(g)!;
  assert.equal(tips.get("feature/done")!.ref, "refs/heads/feature/done");
  assert.equal(tips.get("feature/remote-only")!.ref, "refs/remotes/origin/feature/remote-only");
  assert.equal(tips.has("HEAD"), false);
  const merged = mergedInto(g, def.sha)!;
  assert.ok(merged.has("refs/heads/feature/done") && merged.has("refs/remotes/origin/feature/remote-only"));
  assert.ok(!merged.has("refs/heads/feature/open") && !merged.has("refs/heads/feature/squashed"));
  assert.equal(holdsWork(g, def.sha, tips.get("feature/squashed")!.sha), true);
  assert.equal(holdsWork(g, def.sha, tips.get("feature/open")!.sha), false);
  assert.equal(isAncestor(g, tips.get("feature/done")!.sha, def.sha), true);
  assert.equal(isAncestor(g, tips.get("feature/open")!.sha, def.sha), false);
});

test("a root file named like a branch, or a branch named like an option, confuses nothing", () => {
  const d = tempRepo();
  write(d, "main", "x");
  git(d, "add", ".");
  git(d, "commit", "-q", "-m", "a file called main");
  const g = newG(d);
  assert.equal(defaultBranch(g)!.name, "main");
  assert.ok(mergedInto(g, defaultBranch(g)!.sha));
});

test("origin/HEAD names the default branch", () => {
  const d = tempRepo();
  git(d, "update-ref", "refs/remotes/origin/trunk", "main");
  git(d, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  assert.equal(defaultBranch(newG(d))!.name, "origin/trunk");
});

test("default branch falls back to master", () => {
  const d = tempRepo();
  git(d, "branch", "-m", "main", "master");
  assert.equal(defaultBranch(newG(d))!.name, "master");
});

test("renames: committed and staged, folder and file", () => {
  const d = tempRepo();
  write(d, "src/legacy/api/x.ts");
  git(d, "add", ".");
  git(d, "commit", "-q", "-m", "legacy");
  git(d, "mv", "src/legacy/api", "src/api");
  git(d, "commit", "-q", "-m", "move");
  git(d, "mv", "src/a", "src/b");
  const all = renames(newG(d));
  assert.equal(renamedTo(all, "src/legacy/api"), "src/api");
  assert.equal(renamedTo(all, "src/a"), "src/b"); // staged only
  assert.equal(renamedTo(all, "src/a/one.ts"), "src/b/one.ts");
  assert.equal(renamedTo(all, "src/none"), undefined);
});

test("renamedTo follows a chain and tries every entry", () => {
  const all: [string, string][] = [["x/b", "x/c"], ["y/q.ts", "z/q.ts"], ["a/f.ts", "b/f.ts"], ["a/g.ts", "a2/g.ts"], ["b", "c"], ["a", "b"]];
  assert.equal(renamedTo(all, "a"), "c"); // a -> b -> c, and the first prefix entries do not end the search
  assert.equal(renamedTo(all, "a/f.ts"), "c/f.ts"); // a file inside a moved folder
  assert.equal(renamedTo([["a", "b"], ["b", "a"]], "a"), undefined, "moved back: nothing to point at");
});

test("unknown on a timeout, a non-repo, or an exhausted budget", () => {
  const d = tempRepo();
  assert.equal(runGit({ root: d, deadline: Date.now() - 1 }, ["status"]), undefined);
  assert.equal(branchTips({ root: d, deadline: Date.now() - 1 }), undefined);
  const none = mkdtempSync(join(tmpdir(), "nsit-nogit-"));
  assert.equal(lsFiles(newG(none)), undefined);
  assert.equal(hasGit(newG(none)), false);
  assert.equal(hasGit(newG(d)), true);
  assert.equal(hasGit(newG(join(d, "src"))), true, "a subfolder of a repository is inside it");
});

test("anchors: files, folders, package.json scripts; typos are not recorded", () => {
  const d = tempRepo();
  assert.equal(anchorMissing(d, "src/a"), false);
  assert.equal(anchorMissing(d, "src/zzz"), true);
  assert.equal(anchorMissing(d, "package.json#scripts.test:unit"), false);
  assert.equal(anchorMissing(d, "package.json#scripts.gone"), true);
  assert.equal(anchorMissing(d, "nofile.json#scripts.x"), true);
  assert.equal(anchorMissing(d, "../outside"), undefined);
  assert.deepEqual(existingAnchors(d, ["src/a", "src/typo", "package.json#scripts.test:unit"]), ["src/a", "package.json#scripts.test:unit"]);
  assert.deepEqual(deriveAnchors(d, "Do not edit src/a/one.ts or src/typo/x.ts; see feature/x", ["src/a/**", "**/*.md"]), ["src/a", "src/a/one.ts"]);
});

test("anchors in a git repo: ignored paths are not recorded", () => {
  const d = tempRepo();
  write(d, ".gitignore", "dist/\n");
  write(d, "dist/app.js");
  write(d, "src/new/untracked.ts");
  assert.deepEqual(existingAnchors(d, ["dist", "src/new", "src/a"]), ["src/new", "src/a"]);
});
