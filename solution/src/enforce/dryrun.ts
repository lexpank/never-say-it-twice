// A dry run for a rule just saved: which recent commands it would have caught, and warnings when it looks wrong.
import type { Rule } from "../store/schema.ts";
import { readLog } from "../learn/failure.ts";
import { recentBash } from "../state/session.ts";
import { hits, matchOf } from "./match.ts";
import { recommended } from "./mdrules.ts";

const prog = (c: string) => c.split(/\s+/)[0]!.replace(/^.*\//, "");
const some = (xs: string[]) => [...new Set(xs)].slice(0, 3).join(", ");

/** Lines for the reply to remember/update_rule; empty unless the rule has a forbidden command. */
export function dryRun(root: string, r: Rule): string[] {
  if (!matchOf(r)?.commands?.length) return [];
  const session = recentBash(root);
  let seen = [...session];
  try {
    seen = [...seen, ...Object.values(readLog(root)).map((e) => e.command)];
  } catch {
    /* the session's commands are enough */
  }
  const bash = (command: string) => hits(r, { tool: "Bash", command, root });
  const hit = seen.filter(bash);
  const rec = recommended(r.text);
  const family = new Set([...hit.map(prog), ...rec]);
  const lines: string[] = [];
  if (hit.length) lines.push(`would have matched: ${some(hit)} (this session)`);
  const miss = seen.filter((c) => !bash(c) && family.has(prog(c)));
  if (miss.length) lines.push(`would not match: ${some(miss)}`);
  const bad = rec.find((w) => bash(`${w} install`) || hit.some((c) => prog(c) === w));
  if (bad) lines.push(`⚠ this rule would also block ${bad}, which its text recommends. Narrow it: update_rule id ${r.id} with enforce.match.commands (or commands) for just the forbidden form.`);
  else if (!hit.length && session.length >= 5) lines.push(`⚠ matches no command seen yet (checked ${session.length}). If that is wrong, fix the pattern: update_rule id ${r.id} with commands.`);
  return lines;
}
