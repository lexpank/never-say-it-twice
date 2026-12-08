// How rules read when they are shown to Claude or the user.
import type { Rule } from "../store/schema.ts";
import { WORDS_TAIL, WRAPPER_PREFIX } from "../enforce/saferegex.ts";

/** A command regex as a person would write it: `\\bnpm\\b` -> npm. */
export const readable = (p: string) =>
  p.split(WRAPPER_PREFIX).join("").split(WORDS_TAIL).join(" …").replace(/\(\?:\\s\|\$\)$/, "")
    .replace(/\\b/g, "").replace(/\\s[+*?]?/g, " ").replace(/\\[dwSDW][+*?]?/g, "…").replace(/\\(.)/g, "$1");

export function describeScope(r: Rule): string {
  const s = r.scope;
  const parts: string[] = [];
  if (s.paths?.length) parts.push(s.paths.join(", "));
  if (s.tools?.length) parts.push(`tools ${s.tools.join(", ")}`);
  if (s.commands?.length) parts.push(`commands ${s.commands.map((c) => `\`${readable(c)}\``).join(", ")}`);
  return parts.length ? parts.join("; ") : "whole project";
}

export function describeExpiry(r: Rule): string {
  const e = r.expires;
  if (!e) return "";
  switch (e.type) {
    case "date":
      return `until ${e.at.slice(0, 10)}`;
    case "until-merged":
      return `until ${e.branch} is merged`;
    case "until-file-gone":
      return `until ${e.path} is gone`;
    case "manual":
      return "until told otherwise";
  }
}

/** One line for context injection: text, why, who and when, id. */
export function contextLine(r: Rule): string {
  const meta = [r.why ? `why: ${r.why}` : "", r.probation ? "learned" : "", `${r.who}, ${r.when.slice(0, 10)}`, describeExpiry(r)].filter(Boolean).join("; ");
  return `- ${r.text} (${meta}) [${r.id}]`;
}
