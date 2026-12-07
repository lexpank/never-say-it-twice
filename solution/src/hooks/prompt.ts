// UserPromptSubmit: notice decision-like messages (C4) and bring up rules the prompt talks about (C7).
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { context, type Handler } from "./io.ts";
import { detect } from "../capture/phrases.ts";
import { capNote, overBudget, readSession, updateSession } from "../state/session.ts";
import type { Rule } from "../store/schema.ts";
import { load } from "../store/store.ts";
import { markShown, overflow, recall, renderRules, roomFor } from "./recall.ts";
import { tool } from "./names.ts";
import { isLive, namedPaths } from "../recall/select.ts";
import { words } from "../recall/topics.ts";
import { mdRules } from "../enforce/mdrules.ts";
import { matchOf } from "../enforce/match.ts";
import { safeRegex, testCapped } from "../enforce/saferegex.ts";
import { countBreaks } from "../enforce/violations.ts";
import { foldDenied, recordEvidence } from "../enforce/saves.ts";

const CORRECTION = /^\s*(no,|stop using\b|don'?t use\b|i (told|said|asked) you|i said|we don'?t|why did you|you (used|ran)|not \w+[,!]? (use|run))|\b(i told you|we said)\b/i;

/** A user correction right after an action that hit a rule: the live rules of the last turn's actions it is about, not yet counted that turn. */
export function corrected(prompt: string, last: { ran?: string[]; broken: string[] }, rules: Rule[], counted = false): Rule[] {
  if (!last.ran?.length || !CORRECTION.test(prompt)) return [];
  const ran = rules.filter((r) => isLive(r) && last.ran!.includes(r.id) && (counted || !last.broken.includes(r.id)));
  const w = words(prompt);
  return ran.filter((r) => [...words(r.text)].some((x) => w.has(x)));
}

/** Live rules not yet blocking whose forbidden command or path the prompt names: the user asks for that action. */
export function asked(prompt: string, rules: Rule[]): string[] {
  return rules
    .filter((r) => {
      const m = isLive(r) && r.enforce?.mode !== "block" ? matchOf(r) : undefined;
      if (!m) return false;
      const prefix = (g: string) => g.split(/[*?{]/)[0]!.replace(/\/$/, "");
      return !!m.commands?.some((c) => { const re = safeRegex(c); return !!re && testCapped(re, prompt); }) || !!m.paths?.some((g) => prefix(g) && prompt.includes(prefix(g)));
    })
    .map((r) => r.id);
}

// A reply that keeps the rule itself ("yes, always do that"), not one that allows the action ("yes, go ahead"): a closed set of whole replies that only point back at the reminder.
// Any other word ("yes, always use npm") is a statement of its own, not a confirmation.
const KEEP_REPLY = /^(?:yes|yep|yeah|yup|right|correct|exactly)(?: (?:always do (?:that|it)|always keep (?:that|it|this)|keep (?:that|it|this)|do (?:that|it) (?:always|every time|from now on)|like that(?: from now on)?|always|from now on|every time))+$/;

/** The one rule the user's reply confirms: a closed-set reply, and exactly one rule shown by the last turn's tool calls. None when unsure (several shown: the reply cannot say which). */
export function confirmedRule(prompt: string, shown: Rule[]): Rule | undefined {
  const reply = prompt.toLowerCase().replace(/['’]/g, " ").replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  return shown.length === 1 && prompt.length < 60 && !prompt.includes("?") && KEEP_REPLY.test(reply) ? shown[0] : undefined;
}

const AFFIRM = /^\s*(yes|yep|yeah|y|ok(ay)?|sure|go ahead|do it|proceed|fine|please do|confirmed?)\b/i;

/** Did Claude's last message ask something? Reads the tail of the transcript; unsure (no file, no text, bad JSON) is "no". */
export function askedQuestion(file: unknown, prompt?: string): boolean {
  if (typeof file !== "string") return false;
  try {
    const fd = openSync(file, "r");
    let tail: string;
    try {
      const size = fstatSync(fd).size;
      const at = Math.max(0, size - 65536);
      const buf = Buffer.alloc(size - at);
      readSync(fd, buf, 0, buf.length, at);
      tail = buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
    let skipCurrent = typeof prompt === "string"; // the current prompt may already be in the transcript: skip it once
    for (const line of tail.split("\n").reverse()) {
      let e: { type?: string; message?: { content?: unknown } };
      try {
        e = JSON.parse(line);
      } catch {
        continue; // blank, or the line the 64 KB cut in half
      }
      const c = e.message?.content;
      // a real user message (not a tool_result) ends the walk: an older question is not the one being answered
      if (e.type === "user" && skipCurrent) {
        const own = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
        if (own.trim() === prompt!.trim()) {
          skipCurrent = false;
          continue;
        }
      }
      if (e.type === "user" && (typeof c === "string" || (Array.isArray(c) && c.some((b) => b?.type !== "tool_result")))) return false;
      if (e.type !== "assistant") continue;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
      if (!text.trim()) continue; // a tool call only: look further back
      const t = text.replace(/https?:\/\/\S+/g, "url").trim(); // a ? inside a URL is not a question
      return t.endsWith("?") || /\?[^\n]{0,40}(?:\n[^\n]{0,80})?$/.test(t.slice(-200));
    }
  } catch {
    /* unreadable: no exemption */
  }
  return false;
}

export const NUDGE = `never-say-it-twice: if this message sets a lasting rule or decision, save it with ${tool("remember")} (narrowest scope; "until …" goes in expires; include why). Also when you edit CLAUDE.md. Ignore if it only concerns this task.`;

export const userPromptSubmit: Handler = (payload, root) => {
  const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  const tier = detect(prompt);
  const sid = payload.session_id ?? "unknown";
  foldDenied(root, sid);
  // A new turn starts: record its signal (or clear the last one). Skip the write when there is nothing to change.
  const snap = readSession(root, sid);
  const last = snap.turn;
  const store = load(root);
  let broke: Rule[] = [];
  let broken: string[] = []; // the new turn's pass: the correction's rules (counted now or before) are not counted again for the revert
  let askedIds: string[] = [];
  try {
    if (!store.readOnly) {
      const all = [...store.rules, ...mdRules(root, store.rules)];
      const hit = corrected(prompt, last, all, true);
      broken = hit.map((r) => r.id);
      broke = hit.filter((r) => !last.broken.includes(r.id));
      askedIds = asked(prompt, all);
      // "yes, go ahead" answers a question Claude just asked (the reminder it raised): those rules' actions are the user's say-so (a blocking rule still needs allow_once)
      if (prompt.length < 80 && AFFIRM.test(prompt) && askedQuestion(payload.transcript_path, prompt)) askedIds.push(...all.filter((r) => last.shown?.includes(r.id) && isLive(r) && r.enforce?.mode !== "block" && !askedIds.includes(r.id)).map((r) => r.id));
    }
  } catch {
    /* no correction counted */
  }
  if (tier || last.signal || last.broken.length || last.ran?.length || last.asked?.length || last.shown?.length || last.denied?.length || last.reminded?.length || last.saved?.length || broken.length || askedIds.length) {
    try {
      updateSession(root, sid, (s) => {
        s.turn = tier ? { signal: tier, captured: false, broken, asked: askedIds } : { signal: null, captured: false, broken, asked: askedIds };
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
  let saved: string[] = [];
  try {
    const all = [...store.rules, ...mdRules(root, store.rules)];
    const sure = store.readOnly ? undefined : confirmedRule(prompt, all.filter((r) => isLive(r) && last.shown?.includes(r.id)));
    if (sure) saved.push(...recordEvidence(root, sid, [{ rule: sure, kind: "confirmed" }], "user confirmed"));
  } catch {
    /* not counted */
  }
  // Reminded on a Read, and no edit hit the rule by turn end: the reminder was enough.
  try {
    const kept = (last.reminded ?? []).filter((id) => !last.ran?.includes(id) && !last.broken.includes(id) && !last.saved?.includes(id));
    if (kept.length && !store.readOnly) {
      const rules = [...store.rules, ...mdRules(root, store.rules)];
      saved.push(...recordEvidence(root, sid, rules.filter((r) => kept.includes(r.id) && isLive(r)).map((rule) => ({ rule, kind: "reminded" as const })), "read, then left alone"));
    }
  } catch {
    /* not counted */
  }
  if (lines.length) parts.push(lines.join("\n"));
  if (tier === "strong") parts.push(NUDGE);
  let shown: string[] = [];
  let named: string[] = [];
  if (!store.readOnly && prompt) {
    const found = recall(root, payload, store.rules, { prompt, named: namedPaths(root, prompt), root }, "talk");
    const capped = found.length > 0 && overBudget(root, sid);
    if (capped) {
      const paused = capNote(root, sid);
      if (paused) parts.push(paused);
    }
    // over the session cap only rules that forbid something (and lessons) speak; the rest are named, not marked as seen
    const speak = capped ? found.filter((x) => x.kind === "lesson" || matchOf(x)) : found;
    const r = renderRules("never-say-it-twice: project rules related to this request:", speak, roomFor(parts.join("\n\n").length), 3);
    if (r.text) parts.push(r.text);
    const more = overflow(snap, [...r.left, ...found.filter((x) => !speak.includes(x)).map((x) => x.id)]);
    if (more.line) parts.push(more.line);
    shown = r.included;
    named = more.fresh;
  }
  const user = [...lines, ...saved].join("\n");
  const out = parts.length ? { ...context("UserPromptSubmit", parts.join("\n\n")), ...(user ? { systemMessage: user } : {}) } : user ? { systemMessage: user } : undefined;
  markShown(root, payload, shown, "talk", named);
  return out;
};
