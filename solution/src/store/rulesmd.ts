// RULES.md: the rules as a person reads them in a pull request. Deterministic (no counters, no clock), so a diff shows only changed knowledge.
import type { Rule } from "./schema.ts";
import { describeExpiry, readable } from "../recall/format.ts";

const ENDED_SHOWN = 10;
const one = (t: string) => t.replace(/\s+/g, " ").trim();

/** Where a rule applies, as a heading: "" for the whole project; sorts everywhere, then paths, commands, tools. */
function heading(r: Rule): string {
  const s = r.scope;
  if (s.paths?.length) return `1${s.paths.join(", ")}`;
  if (s.commands?.length) return `2Commands: ${s.commands.map(readable).join(", ")}`;
  if (s.tools?.length) return `3Tools: ${s.tools.join(", ")}`;
  return "";
}

export function render(rules: Rule[]): string {
  const out = ["# Project rules (never-say-it-twice)", "<!-- generated from rules.json; edit with /remember, /forget, update_rule -->"];
  const live = rules.filter((r) => r.status === "active");
  const groups = new Map<string, Rule[]>();
  for (const r of live) groups.set(heading(r), [...(groups.get(heading(r)) ?? []), r]);
  for (const key of [...groups.keys()].sort()) {
    out.push("", `## ${key ? key.slice(1) : "Everywhere"}`);
    for (const r of groups.get(key)!.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const meta = [`${r.who}, ${r.when.slice(0, 10)}`, describeExpiry(r), r.id].filter(Boolean).join(" · ");
      out.push(`- ${one(r.text)}${r.why ? ` — why: ${one(r.why)}` : ""} · ${meta}`);
    }
  }
  const ended = rules.filter((r) => r.status !== "active" && r.ended).sort((a, b) => (a.ended!.at < b.ended!.at ? 1 : a.ended!.at > b.ended!.at ? -1 : a.id < b.id ? -1 : 1)).slice(0, ENDED_SHOWN);
  if (ended.length) out.push("", "## Ended", ...ended.map((r) => `- ~~${one(r.text)}~~ — ${r.status} ${r.ended!.at.slice(0, 10)}${r.ended!.why ? ` (${one(r.ended!.why)})` : ""}`));
  return out.join("\n") + "\n";
}
