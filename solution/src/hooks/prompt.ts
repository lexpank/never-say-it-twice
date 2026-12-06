// UserPromptSubmit: notice decision-like messages (C4) and bring up rules the prompt talks about (C7).
import { context, type Handler } from "./io.ts";
import { detect, snippet } from "../capture/phrases.ts";
import { readSession, updateSession } from "../state/session.ts";
import { load } from "../store/store.ts";
import { recall, ruleBlock } from "./recall.ts";
import { tool } from "./names.ts";

export const NUDGE = `never-say-it-twice: this message may state a lasting rule or decision. If it does, call ${tool("remember")} (narrowest scope; an "until …" condition goes into expires; include why if given). If it only concerns the current task, ignore this.`;

export const userPromptSubmit: Handler = (payload, root) => {
  const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  const tier = detect(prompt);
  const sid = payload.session_id ?? "unknown";
  // A new turn starts: record its signal (or clear the last one). Skip the write when there is nothing to change.
  if (tier || readSession(root, sid).turn.signal) {
    updateSession(root, sid, (s) => {
      s.turn = tier ? { signal: tier, snippet: snippet(prompt), captured: false } : { signal: null, captured: false };
    });
  }

  const parts: string[] = [];
  if (tier === "strong") parts.push(NUDGE);
  const store = load(root);
  if (!store.readOnly && prompt) {
    const rules = recall(root, payload, store.rules, { prompt });
    if (rules.length) parts.push(ruleBlock("never-say-it-twice: project rules related to this request:", rules));
  }
  return parts.length ? context("UserPromptSubmit", parts.join("\n\n")) : undefined;
};
