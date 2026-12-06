// SessionStart (C6): a short briefing of project-wide rules, and a count of the scoped ones.
import { context, type Handler } from "./io.ts";
import { load } from "../store/store.ts";
import { isLive } from "../recall/select.ts";
import type { Rule } from "../store/schema.ts";
import { cleanupSessions, updateSession } from "../state/session.ts";
import { markSurfaced, ruleBlock } from "./recall.ts";
import { tool } from "./names.ts";
import type { Kind } from "../store/schema.ts";

const MAX_BRIEF = 12;

/** Rules not tied to a folder are about how to work in general (use pnpm, never push to main): brief them. */
const briefed = (r: Rule) => !r.scope.paths?.length;
const KIND_RANK: Record<Kind, number> = { constraint: 0, decision: 1, lesson: 2, preference: 3 };

/** In the briefing, a command- or tool-scoped rule says what it is about. */
function withScope(r: Rule): Rule {
  const s = r.scope;
  const about = [s.commands?.length ? `commands matching /${s.commands.join("/, /")}/` : "", s.tools?.length ? `tools ${s.tools.join(", ")}` : ""].filter(Boolean);
  return about.length ? { ...r, text: `${r.text} [applies to ${about.join("; ")}]` } : r;
}

export const sessionStart: Handler = (payload, root) => {
  const sid = payload.session_id ?? "unknown";
  if (payload.source === "compact" || payload.source === "clear") {
    // A fresh context: rules shown before are gone from it, so they may be shown again.
    updateSession(root, sid, (s) => {
      s.epoch++;
    });
  } else cleanupSessions(root);

  const store = load(root);
  if (store.readOnly) {
    return context(
      "SessionStart",
      `never-say-it-twice: project memory is paused: ${store.readOnly}. Nothing will be remembered until .claude/memory/rules.json is fixed. Tell the user once.`,
    );
  }
  const live = store.rules.filter((r) => isLive(r));
  if (live.length === 0) return;

  const wide = live
    .filter(briefed)
    .sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || (a.when < b.when ? 1 : -1))
    .slice(0, MAX_BRIEF);
  const scoped = live.filter((r) => !briefed(r)).length;
  const lines = [
    `Project memory (never-say-it-twice). To keep a new lasting rule: ${tool("remember")}. To see all: ${tool("list_rules")}.`,
  ];
  if (wide.length) lines.push(ruleBlock("Rules for this project:", wide.map(withScope)));
  const more = live.filter(briefed).length - wide.length;
  if (more > 0) lines.push(`${more} more rule${more === 1 ? "" : "s"} like these: see list_rules.`);
  if (scoped > 0) lines.push(`${scoped} more rule${scoped === 1 ? " applies" : "s apply"} to specific folders; they will be shown when those files are touched.`);
  markSurfaced(root, payload, wide.map((r) => r.id));
  return context("SessionStart", lines.join("\n"));
};
