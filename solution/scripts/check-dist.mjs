// Fails when dist/nsit.mjs is not what a fresh build of src/ produces (dist/ is committed, so it must not drift).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(mkdtempSync(join(tmpdir(), "nsit-dist-")), "nsit.mjs");
const esbuild = join(import.meta.dirname, "..", "node_modules", ".bin", "esbuild");
execFileSync(esbuild, ["src/cli.ts", "--bundle", "--platform=node", "--target=node20", "--format=esm", `--outfile=${out}`, "--legal-comments=none", "--log-level=warning"], { cwd: join(import.meta.dirname, "..") });
const fresh = readFileSync(out, "utf8");
const committed = readFileSync(join(import.meta.dirname, "..", "dist", "nsit.mjs"), "utf8");
if (fresh !== committed) {
  console.error("dist/nsit.mjs is out of date: run `npm run build` and commit dist/.");
  process.exit(1);
}
console.log("dist/nsit.mjs is up to date.");
