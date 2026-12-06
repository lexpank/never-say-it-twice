import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirs: string[] = [];
// exit hook, not after(): runs for helpers called outside a test too
process.on("exit", () => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Also remove this path (a symlink, say) at exit. */
export const removeAtExit = (p: string) => void dirs.push(p);

/** A temp dir that is removed when the test process exits. */
export function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  removeAtExit(d);
  return d;
}
