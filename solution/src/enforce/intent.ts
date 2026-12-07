// What kind of task a tool call is, for telling an alternative to a denied or failed action from an unrelated call.
import { createHash } from "node:crypto";
import { parseCommand } from "../learn/command.ts";
import type { Action } from "./match.ts";

const PMS = new Set(["npm", "pnpm", "yarn", "bun"]);
/** Words that name a task and never hold a value. */
const KNOWN = new Set("install test build push pull commit add run lint format start dev deploy publish clean check fetch clone checkout merge rebase status diff migrate typecheck tsc serve watch up down make cargo go git docker pytest".split(" "));
const ALIAS: Record<string, string> = { i: "install", add: "install", ci: "install", t: "test", "run-script": "run" };

/** The task a Bash command does, whatever program does it: install, test, build, push... `run test:unit` is "test". */
export function intentKey(command: string): string | undefined {
  const p = parseCommand(command);
  if (!p) return;
  const w = p.program.split(" ");
  const v = p.script ?? (w[1] === "-m" ? w[2] : w[1]);
  const k = !v ? (PMS.has(p.base) ? "install" : p.base) : (ALIAS[v] ?? v).split(/[:_-]/)[0] || v;
  return KNOWN.has(k) ? k : `h${createHash("sha1").update(k).digest("hex").slice(0, 8)}`; // an unknown word may be a program, script or value of the user's own: kept only as a hash, like a path
}

/** Tool family and task: "bash:install", or "file:<hash of the path>" for an edit (the same file is the same task; the path itself is not kept). */
export function taskKey(a: Action): string | undefined {
  if (a.command !== undefined) {
    const k = intentKey(a.command);
    return k && `bash:${k}`;
  }
  return a.path ? `file:${createHash("sha1").update(a.path).digest("hex").slice(0, 12)}` : undefined;
}
