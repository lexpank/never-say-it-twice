// Stop (C5): if the user's message looked like a correction and nothing was saved, ask Claude once
// to check. Strong decision phrases are already handled by the nudge at prompt time, so they are not
// asked about again (a second ask makes Claude end its turn with a remark about memory instead of
// its real answer). Silent on ordinary turns, and never loops.
import { context, type Handler } from "./io.ts";
import { readSession, updateSession } from "../state/session.ts";
import { tool } from "./names.ts";

export const stop: Handler = (payload, root) => {
  if (payload.stop_hook_active) return;
  const sid = payload.session_id ?? "unknown";
  const turn = readSession(root, sid).turn;
  if (turn.signal !== "weak" || turn.captured) return;
  try {
    updateSession(root, sid, (s) => {
      s.turn = { signal: null, captured: false, broken: s.turn.broken }; // at most once per turn
    });
  } catch {
    /* the check still goes out */
  }
  const quoted = turn.snippet ? ` ("${turn.snippet}")` : "";
  return context(
    "Stop",
    `never-say-it-twice: before finishing, check whether the user's last message${quoted} set a lasting rule, gave a correction or a reason worth keeping. If yes, call ${tool("remember")} (or ${tool("update_rule")} to add a reason to an existing rule). If there is nothing worth keeping, end your turn without writing anything more: your previous message stays the answer.`,
  );
};
