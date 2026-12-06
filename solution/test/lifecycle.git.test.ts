import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultBranch, git as runGit, isMerged, lsFiles, newG, renamedTo, renames } from "../src/lifecycle/git.ts";
import { anchorMissing, deriveAnchors, existingAnchors } from "../src/lifecycle/anchors.ts";
import { branchWithCommit, git, tempRepo, write } from "./helpers/repo.ts";

test("isMerged: merged, not merged, squash merged, missing branch", () => {
  const d = tempRepo();
  branchWithCommit(d, "feature/open");
  branchWithCommit(d, "feature/done");
  branchWithCommit(d, "feature/squashed");
  git(d, "merge", "-q", "--no-ff", "-m", "Merge feature/done", "feature/done");
  git(d, "merge", "-q", "--squash", "feature/squashed");
  git(d, "commit", "-q", "-m", "Add squashed work (#12) feature/squashed");
  git(d, "branch", "-D", "feature/squashed");
  const g = newG(d);
  assert.equal(defaultBranch(g), "main");
  assert.equal(isMerged(g, "feature/done"), "merged");
  assert.equal(isMerged(g, "feature/open"), "not-merged");
  assert.equal(isMerged(g, "feature/squashed"), "merged"); // branch deleted, message found
  assert.equal(isMerged(g, "feature/nope"), "missing");
  assert.equal(isMerged(g, "--output=x"), undefined);
});

test("isMerged finds the branch as origin/<branch> and uses origin/HEAD", () => {
  const d = tempRepo();
  branchWithCommit(d, "feature/r");
  git(d, "merge", "-q", "--ff-only", "feature/r");
  git(d, "update-ref", "refs/remotes/origin/feature/remote-only", "feature/r");
  git(d, "branch", "-D", "feature/r");
  git(d, "update-ref", "refs/remotes/origin/trunk", "main");
  git(d, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  const g = newG(d);
  assert.equal(defaultBranch(g), "origin/trunk");
  assert.equal(isMerged(g, "feature/remote-only"), "merged");
});

test("default branch falls back to master", () => {
  const d = tempRepo();
  git(d, "branch", "-m", "main", "master");
  assert.equal(defaultBranch(newG(d)), "master");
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

test("unknown on a timeout, a non-repo, or an exhausted budget", () => {
  const d = tempRepo();
  assert.equal(runGit({ root: d, deadline: Date.now() - 1 }, ["status"]), undefined);
  assert.equal(isMerged({ root: d, deadline: Date.now() - 1 }, "main"), undefined);
  const none = mkdtempSync(join(tmpdir(), "nsit-nogit-"));
  assert.equal(lsFiles(newG(none)), undefined);
  assert.equal(isMerged(newG(none), "x"), undefined);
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
