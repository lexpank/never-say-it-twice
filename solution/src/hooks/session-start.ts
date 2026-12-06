// SessionStart (C6): a short briefing of project-wide rules, and a count of the scoped ones.
import { context, type Handler } from "./io.ts";
import { load } from "../store/store.ts";
import { isLive, isProjectWide } from "../recall/select.ts";
import { cleanupSessions, updateSession } from "../state/session.ts";
import { markSurfaced, ruleBlock } from "./recall.ts";
import { tool } from "./names.ts";
import type { Kind } from "../store/schema.ts";

const MAX_BRIEF = 12;
const KIND_RANK: Record<Kind, number> = { constraint: 0, decision: 1, lesson: 2, preference: 3 };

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
    .filter(isProjectWide)
    .sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || (a.when < b.when ? 1 : -1))
    .slice(0, MAX_BRIEF);
  const scoped = live.length - live.filter(isProjectWide).length;
  const lines = [
    `Project memory (never-say-it-twice). To keep a new lasting rule: ${tool("remember")}. To see all: ${tool("list_rules")}.`,
  ];
  if (wide.length) lines.push(ruleBlock("Rules for this whole project:", wide));
  const more = live.filter(isProjectWide).length - wide.length;
  if (more > 0) lines.push(`${more} more project-wide rule${more === 1 ? "" : "s"}: see list_rules.`);
  if (scoped > 0) lines.push(`${scoped} more rule${scoped === 1 ? " applies" : "s apply"} to specific folders, tools or commands; they will be shown when relevant.`);
  markSurfaced(root, payload, wide.map((r) => r.id));
  return context("SessionStart", lines.join("\n"));
};
