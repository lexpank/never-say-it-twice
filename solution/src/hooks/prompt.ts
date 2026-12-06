// UserPromptSubmit: notice decision-like messages (C4) and bring up rules the prompt talks about (C7).
import { context, type Handler } from "./io.ts";
import { detect, snippet } from "../capture/phrases.ts";
import { readSession, updateSession } from "../state/session.ts";
import type { Rule } from "../store/schema.ts";
import { load } from "../store/store.ts";
import { markShown, recall, ruleBlock } from "./recall.ts";
import { tool } from "./names.ts";
import { isLive } from "../recall/select.ts";
import { words } from "../recall/topics.ts";
import { mdRules } from "../enforce/mdrules.ts";
import { countBreaks } from "../enforce/violations.ts";

const CORRECTION = /^\s*(no\b|stop\b|don'?t\b|i (told|said|asked) you|i said|we don'?t|why did you|you (used|ran)|again\b|not \w+[,!]? (use|run))|\b(i told you|i said|we said|as i said|again!?)\b/i;

/** A user correction right after an action that hit a rule: the live rules of the last turn's actions it is about, not yet counted that turn. */
function corrected(prompt: string, last: { ran?: string[]; broken: string[] }, rules: Rule[]): Rule[] {
  if (!last.ran?.length || !CORRECTION.test(prompt)) return [];
  const ran = rules.filter((r) => isLive(r) && last.ran!.includes(r.id) && !last.broken.includes(r.id));
  const w = words(prompt);
  const named = ran.filter((r) => [...words(r.text)].some((x) => w.has(x)));
  return ran.length === 1 ? ran : named;
}

export const NUDGE = `never-say-it-twice: if this message sets a lasting rule or decision, save it with ${tool("remember")} (narrowest scope; "until …" goes in expires; include why). Also when you edit CLAUDE.md. Ignore if it only concerns this task.`;

export const userPromptSubmit: Handler = (payload, root) => {
  const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  const tier = detect(prompt);
  const sid = payload.session_id ?? "unknown";
  // A new turn starts: record its signal (or clear the last one). Skip the write when there is nothing to change.
  const last = readSession(root, sid).turn;
  const store = load(root);
  let broke: Rule[] = [];
  try {
    if (!store.readOnly) broke = corrected(prompt, last, [...store.rules, ...mdRules(root, store.rules)]);
  } catch {
    /* no correction counted */
  }
  const broken = broke.map((r) => r.id);
  if (tier || last.signal || last.broken.length || last.ran?.length) {
    try {
      updateSession(root, sid, (s) => {
        s.turn = tier ? { signal: tier, snippet: snippet(prompt), captured: false, broken } : { signal: null, captured: false, broken };
      });
    } catch {
      /* a failed write must not swallow the rest of the answer */
    }
  }

  const parts: string[] = [];
  let lines: string[] = [];
  try {
    if (broke.length) lines = countBreaks(root, sid, broke, "user correction");
  } catch {
    /* not counted */
  }
  if (lines.length) parts.push(lines.join("\n"));
  if (tier === "strong") parts.push(NUDGE);
  let shown: string[] = [];
  if (!store.readOnly && prompt) {
    const rules = recall(root, payload, store.rules, { prompt }, "talk");
    if (rules.length) parts.push(ruleBlock("never-say-it-twice: project rules related to this request:", rules));
    shown = rules.map((r) => r.id);
  }
  const out = parts.length ? { ...context("UserPromptSubmit", parts.join("\n\n")), ...(lines.length ? { systemMessage: lines.join("\n") } : {}) } : undefined;
  markShown(root, payload, shown, "talk");
  return out;
};
