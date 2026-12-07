// Stop (C5): if the user's message looked like a correction and nothing was saved, ask Claude once
// to check. Strong decision phrases are already handled by the nudge at prompt time, so they are not
// asked about again (a second ask makes Claude end its turn with a remark about memory instead of
// its real answer). Silent on ordinary turns, and never loops.
import { context, type Handler } from "./io.ts";
import { readSession, updateSession } from "../state/session.ts";
import { tool } from "./names.ts";
import { foldDenied } from "../enforce/saves.ts";

export const stop: Handler = (payload, root) => {
  if (payload.stop_hook_active) return;
  const sid = payload.session_id ?? "unknown";
  foldDenied(root, sid);
  const turn = readSession(root, sid).turn;
  if (turn.signal !== "weak" || turn.captured) return;
  try {
    updateSession(root, sid, (s) => {
      s.turn = { signal: null, captured: false, broken: s.turn.broken }; // at most once per turn
    });
  } catch {
    /* the check still goes out */
  }
  return context(
    "Stop",
    `never-say-it-twice: if the user's last message set a lasting rule, a correction or a reason worth keeping, save it with ${tool("remember")} (update_rule adds a reason to an existing rule). Otherwise end your turn without writing more: your previous message stays the answer.`,
  );
};
