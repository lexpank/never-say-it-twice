// SessionStart (C6): a short briefing of project-wide rules, and a count of the scoped ones.
import { mdRules } from "../enforce/mdrules.ts";
import { context, type Handler } from "./io.ts";
import { existsSync } from "node:fs";
import { load, writeLife } from "../store/store.ts";
import { persist } from "../store/persist.ts";
import { memoryPaths } from "../store/paths.ts";
import { readLife } from "../store/lifestate.ts";
import { verifyBacked } from "../enforce/proof.ts";
import { isBriefed, isLive, ranked } from "../recall/select.ts";
import { readStats, violationCount } from "../state/stats.ts";
import type { Rule } from "../store/schema.ts";
import { agentKey, cleanupSessions, readSession, surfacedIn, updateSession } from "../state/session.ts";
import { contextLine, readable } from "../recall/format.ts";
import { markShown, overflowLine, renderRules, roomFor } from "./recall.ts";
import { tool } from "./names.ts";
import { MAX_RULES } from "./ctx.ts";
import { hint, inClaudeMd, prune } from "../curate/report.ts";
import { decayProbation, PROBATION_DAYS, sinceLast } from "../enforce/saves.ts";
import { report, staleBlock, sweep, type Change } from "../lifecycle/sweep.ts";

const MAX_BRIEF = 12;

/** In the briefing, a command- or tool-scoped rule says what it is about. */
function withScope(r: Rule): Rule {
  const s = r.scope;
  const about = [s.commands?.length ? s.commands.map(readable).join(", ") : "", s.tools?.length ? `tools ${s.tools.join(", ")}` : ""].filter(Boolean);
  return about.length ? { ...r, text: `${r.text} [applies to: ${about.join("; ")}]` } : r;
}

export const sessionStart: Handler = (payload, root) => {
  const sid = payload.session_id ?? "unknown";
  if (payload.source === "compact" || payload.source === "clear") {
    // A fresh context: rules shown before are gone from it, so they may be shown again.
    updateSession(root, sid, (s) => {
      s.epoch++;
      s.injected = { chars: 0, events: 0 }; // a new context starts empty
    });
  } else cleanupSessions(root);

  // Startup and resume re-check expiry and anchors (the work context of a compact or clear has not changed).
  let changes: Change[] = [];
  let lost: string[] = [];
  let faded = "";
  if (payload.source !== "compact" && payload.source !== "clear") {
    try {
      ({ changes, notes: lost } = sweep(root));
    } catch {
      /* a failed sweep must not cost the briefing */
    }
    try {
      const n = decayProbation(root);
      if (n) faded = `🍂 retired ${n} unused learned rule${n === 1 ? "" : "s"} (they never came up in ${PROBATION_DAYS} days)`;
    } catch {
      /* decays next time */
    }
    try {
      verifyBacked(root, load(root).rules); // a check counts only when installed, unchanged and passing both cases (cached by mtimes, bounded)
    } catch {
      /* unproven: the rule stays briefed */
    }
    try {
      prune(root);
    } catch {
      /* pruned next time */
    }
  }
  const store = load(root);
  if (store.readOnly) {
    return context(
      "SessionStart",
      `never-say-it-twice: project memory is paused: ${store.readOnly}. Nothing will be remembered until .claude/memory/rules.json is fixed. Tell the user once.`,
    );
  }
  try {
    // RULES.md is written with the next store write; a project that already has rules gets it now
    const md = memoryPaths(root).rulesmd;
    if (store.rules.some((r) => r.status === "active") && !existsSync(md)) persist(root, "rulesmd", md, store.rules);
  } catch {
    /* the readable copy is a nicety */
  }
  const live = store.rules.filter((r) => isLive(r));
  const rep = report(changes);
  const staleRules = store.rules.filter((r) => r.status === "stale").map((r) => ({ id: r.id, text: r.text, why: r.ended?.why ?? "something it points at is gone" }));
  // The stale list is told to Claude when it changed, not at every start.
  const key = staleRules.map((r) => r.id).sort().join(",");
  const life = readLife(root);
  const stale = key !== (life.staleShown ?? "") ? staleBlock(staleRules) : "";
  if (key !== (life.staleShown ?? "")) {
    try {
      writeLife(root, { ...life, staleShown: key });
    } catch {
      /* told again next time */
    }
  }
  let tidy = "";
  let kept: string[] = faded ? [faded] : [];
  if (payload.source !== "compact" && payload.source !== "clear") {
    try {
      kept.push(...sinceLast(root));
    } catch {
      /* told next time */
    }
    try {
      tidy = hint(root);
    } catch {
      /* a hint is optional */
    }
  }
  const notes = [...rep.claude, ...lost, stale, tidy].filter(Boolean);
  const finish = (lines: string[]) => ({ ...context("SessionStart", [...lines, ...notes].join("\n")), ...(rep.user.length + kept.length ? { systemMessage: [...rep.user, ...kept].join("\n") } : {}) });
  if (live.length === 0) {
    const mdCount = mdRules(root, store.rules).length;
    // Nothing to brief, but Claude should know there is a memory to feed.
    return finish(
      store.rules.length
        ? [`Project memory (never-say-it-twice) has no active rules. To keep a new lasting rule: ${tool("remember")}.`]
        : mdCount
          ? [`Project memory (never-say-it-twice) is on: it watches ${mdCount} rule${mdCount === 1 ? "" : "s"} from CLAUDE.md (ids md_…: ${tool("list_rules")}). When the user states a lasting rule, preference or decision, save it with ${tool("remember")}.`]
          : [`Project memory (never-say-it-twice) is on and empty. When the user states a lasting rule, preference or decision, save it with ${tool("remember")}.`],
    );
  }

  const dup = inClaudeMd(root, live);
  // a resumed session keeps what it was already told: only the rest (what did not fit before) is briefed now
  const seen = payload.source === "resume" ? surfacedIn(readSession(root, payload.session_id ?? "unknown"), agentKey(payload.agent_id), "talk") : new Set<string>();
  const stats = readStats(root);
  const briefed = (r: Rule) => isBriefed(r, stats[r.id]?.check?.proven === true && stats[r.id]?.check?.file === r.backedBy);
  const pool = ranked(live.filter((r) => briefed(r) && !dup.has(r.id) && !seen.has(r.id)).map((rule) => ({ rule, how: "topic" as const })), (id) => violationCount(stats[id]), (id) => stats[id]?.surfaced ?? 0).map((m) => m.rule);
  const scoped = live.filter((r) => !briefed(r)).length;
  const head = `Project memory (never-say-it-twice). To keep a new lasting rule: ${tool("remember")}.`;
  const tail: string[] = [];
  if (scoped > 0) tail.push(`${scoped} more rule${scoped === 1 ? " applies" : "s apply"} to specific folders; ${scoped === 1 ? "it" : "they"} will be shown when those files are touched.`);
  const total = store.rules.length + mdRules(root, store.rules).length;
  if (total > MAX_RULES) tail.push(`${total - MAX_RULES} rule${total - MAX_RULES === 1 ? " is" : "s are"} over the ${MAX_RULES} checked on each tool call (newest first), so the oldest are neither enforced nor recalled: retire the ones no longer needed (${tool("forget")}).`);
  const rendered = renderRules("Rules for this project:", pool, roomFor([head, ...tail, ...notes].join("\n").length), MAX_BRIEF, (r) => contextLine(withScope(r)));
  const lines = [head, rendered.text, overflowLine(rendered.left), ...tail].filter(Boolean);
  const out = finish(lines);
  markShown(root, payload, rendered.included, "talk");
  return out;
};
