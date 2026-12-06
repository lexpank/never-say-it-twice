import { context, type Handler } from "./io.ts";
import { load } from "../store/store.ts";

// S1: a one-line note that memory exists. S2 replaces this with the real briefing.
export const sessionStart: Handler = (_payload, root) => {
  const active = load(root).rules.filter((r) => r.status === "active");
  if (active.length === 0) return;
  return context(
    "SessionStart",
    `never-say-it-twice: ${active.length} project rule${active.length === 1 ? "" : "s"} active; relevant ones are shown when they apply. Use the memory tools to remember, list or forget.`,
  );
};
