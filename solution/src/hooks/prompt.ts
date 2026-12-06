// UserPromptSubmit: notice decision-like messages (C4) and bring up rules the prompt talks about (C7).
import { context, type Handler } from "./io.ts";
import { detect, snippet } from "../capture/phrases.ts";
import { readSession, updateSession } from "../state/session.ts";
import { load } from "../store/store.ts";
import { markShown, recall, ruleBlock } from "./recall.ts";
import { tool } from "./names.ts";

export const NUDGE = `never-say-it-twice: this message may state a lasting rule or decision. If it does, call ${tool("remember")} (narrowest scope; an "until …" condition goes into expires; include why if given). Call it even when you also edit CLAUDE.md: memory keeps who, when and why; a rule matching a CLAUDE.md line is kept as its record and not shown twice. If it only concerns the current task, ignore this.`;

export const userPromptSubmit: Handler = (payload, root) => {
  const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  const tier = detect(prompt);
  const sid = payload.session_id ?? "unknown";
  // A new turn starts: record its signal (or clear the last one). Skip the write when there is nothing to change.
  const last = readSession(root, sid).turn;
  if (tier || last.signal || last.broken.length) {
    try {
      updateSession(root, sid, (s) => {
        s.turn = tier ? { signal: tier, snippet: snippet(prompt), captured: false, broken: [] } : { signal: null, captured: false, broken: [] };
      });
    } catch {
      /* a failed write must not swallow the rest of the answer */
    }
  }

  const parts: string[] = [];
  if (tier === "strong") parts.push(NUDGE);
  const store = load(root);
  let shown: string[] = [];
  if (!store.readOnly && prompt) {
    const rules = recall(root, payload, store.rules, { prompt }, "talk");
    if (rules.length) parts.push(ruleBlock("never-say-it-twice: project rules related to this request:", rules));
    shown = rules.map((r) => r.id);
  }
  const out = parts.length ? context("UserPromptSubmit", parts.join("\n\n")) : undefined;
  markShown(root, payload, shown, "talk");
  return out;
};
