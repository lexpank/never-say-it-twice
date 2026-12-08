// A Bash call finished. If it failed, remember how (and say so when it keeps happening); if it worked,
// see whether it is the way round an earlier failure, and let Claude decide whether that is a lesson.
import { context, type Handler, type HookPayload, type HookOutput } from "./io.ts";
import { responseText } from "./post-tool.ts";
import { distinguish, isHowTo, isLookup, isTransient, isTypo, parseCommand } from "../learn/command.ts";
import { cleanCommand, cleanText, keyLine, readLog, recordFailure, signature } from "../learn/failure.ts";
import { isLive, select } from "../recall/select.ts";
import { load } from "../store/store.ts";
import { agentKey, readSession, updateSession } from "../state/session.ts";
import { safeRegex, testCapped } from "../enforce/saferegex.ts";

/** How many tool calls may lie between a failure and the command that got round it. */
const WINDOW = 10;

/** Text of a Bash result: stderr and stdout when given as fields, else whatever text there is. */
function bashText(resp: unknown): string {
  if (resp && typeof resp === "object" && !Array.isArray(resp)) {
    const o = resp as Record<string, unknown>;
    const parts = [o.stderr, o.stdout].filter((x): x is string => typeof x === "string" && x !== "");
    if (parts.length) return parts.join("\n");
  }
  return responseText(resp);
}

/** The exit code from the "Exit code N" line Claude Code puts first in an error. */
const exitCodeOf = (text: string) => {
  const m = /^\s*(?:error:\s*)?exit code:?\s*(\d+)/i.exec(text);
  return m ? Number(m[1]) : undefined;
};

/** `cmd; echo "exit: $?"`: Claude often adds this, which makes every run "succeed". */
const STATUS_ECHO = /\s*;\s*echo\s+["']?[^"';|&]*\$\?["']?\s*$/;

const commandOf = (p: HookPayload) => {
  const c = (p.tool_input as Record<string, unknown> | undefined)?.command;
  return typeof c === "string" ? c.replace(STATUS_ECHO, "") : undefined;
};

/** `cd <project root> && ls && ./tool`: the lesson is about `./tool`, not the steps before it (a cd into a subfolder stays: it can be the fix). */
const LEAD = /^\s*(?:(?:cd|pushd)\s+(?:"\.\/?"|'\.\/?'|\.\/?)(?=[\s;&])|(?:ls|file|cat|which|pwd|head)(?:\s+[^;&|]*)?)\s*(?:&&|;)\s*/;
const core = (command: string) => {
  let c = command;
  for (let m = LEAD.exec(c); m && m[0].length < c.length; m = LEAD.exec(c)) c = c.slice(m[0].length);
  return c;
};

/** The status that echo printed as the last line of the output. */
const echoedCode = (p: HookPayload, text: string) => {
  const c = (p.tool_input as Record<string, unknown> | undefined)?.command;
  if (typeof c !== "string" || !STATUS_ECHO.test(c)) return undefined;
  const m = /(\d+)\s*$/.exec(text.trimEnd().split("\n").pop() ?? "");
  return m ? Number(m[1]) : undefined;
};

/** PostToolUse on Bash: Claude Code sends this for success only; the "Exit code" text is a fallback. */
export const bashDone: Handler = (payload, root) => {
  const resp = payload.tool_response;
  if (resp && typeof resp === "object" && (resp as Record<string, unknown>).interrupted === true) return;
  let text = bashText(resp);
  const echoed = echoedCode(payload, text);
  if (echoed !== undefined) text = text.trimEnd().split("\n").slice(0, -1).join("\n"); // the error, not "exit: 1"
  let code = exitCodeOf(text) || echoed;
  // A pipe into tail/grep hides the exit status: a "how to run it" error in the output counts as the failure.
  const cmd = commandOf(payload);
  if (!code && cmd && isHowTo(text) && parseCommand(cleanCommand(root, cmd))?.filtered) code = 1;
  return code ? failed(payload, root, "PostToolUse", text, code) : succeeded(payload, root);
};

/** PostToolUseFailure on Bash: `error` holds "Exit code N" and the output. */
export const bashFailed: Handler = (payload, root) => {
  const err = typeof payload.error === "string" ? payload.error : responseText(payload.error);
  return failed(payload, root, "PostToolUseFailure", err, exitCodeOf(err));
};

function failed(payload: HookPayload, root: string, event: string, errorText: string, code: number | undefined): HookOutput | void {
  const command = commandOf(payload);
  if (!command || payload.is_interrupt || code === 130 || code === 143) return;
  const cleaned = core(cleanCommand(root, command));
  const parsed = parseCommand(cleaned, cleanText(root, errorText));
  if (!parsed || isLookup(parsed, cleaned)) return;

  const error = keyLine(cleanText(root, errorText));
  const sig = signature(parsed.program, error);
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);

  // What to tell Claude comes first; keeping the books must never get in the way.
  let out: HookOutput | undefined;
  let note = "";
  let count = 1;
  try {
    const rules = load(root).rules;
    const prior = readLog(root)[sig];
    count = (prior?.count ?? 0) + 1;
    // A failure only calls up a lesson it is linked to: another failure of the same command is something else.
    const lessons = select(rules, { tool: "Bash", command }).map((m) => m.rule).filter((r) => r.kind === "lesson" && r.id === prior?.lessonId);
    const linked = !!prior?.lessonId && rules.some((r) => r.id === prior.lessonId && isLive(r));
    const s = readSession(root, sid);
    if (lessons.length) {
      out = context(event, `never-say-it-twice: a saved lesson applies here: ${lessons.map((l) => l.text).join(" | ")}`);
    } else if (count >= 2 && !linked && !s.noted.includes(`${s.epoch}:${agent}:${sig}`)) {
      note = `${s.epoch}:${agent}:${sig}`;
      out = context(
        event,
        `never-say-it-twice: \`${cleaned}\` has failed ${count} times in this project with the same error ("${error}"). When you find the way that works, save it with remember (kind lesson, source failure).`,
      );
    }
  } catch {
    /* no lookup, no note */
  }
  try {
    recordFailure(root, sig, cleaned, error);
  } catch {
    /* the log is a nicety */
  }
  try {
    updateSession(root, sid, (s) => {
      const list = (s.failures[agent] ??= []);
      list.push({ command: cleaned, sig, error, how: isHowTo(errorText), count, call: s.bashCalls[agent] ?? 0, at: new Date().toISOString() });
      s.failures[agent] = list.slice(-10);
      if (note) s.noted.push(note);
    });
  } catch {
    /* the pairing may be missed */
  }
  return out;
}

function succeeded(payload: HookPayload, root: string): HookOutput | void {
  const command = commandOf(payload);
  if (!command) return;
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);
  const cleaned = core(cleanCommand(root, command));
  const worked = parseCommand(cleaned);
  const st = readSession(root, sid);
  // A working command that goes through tail/grep proves nothing (the exit code is theirs); a lookup is no way round.
  // ...unless the failure it answers was a how-to error and its own output (not routed to failed()) is clean.
  if (!worked || isLookup(worked, cleaned)) return;
  const open = (st.failures[agent] ?? []).filter((x) => !x.resolved && parseCommand(x.command)?.family === worked.family);
  if (!open.length || (worked.filtered && !open.some((x) => x.how))) return;

  const resolve = (done: typeof open) => {
    try {
      updateSession(root, sid, (s) => {
        for (const x of s.failures[agent] ?? []) if (done.some((d) => d.sig === x.sig && d.at === x.at)) x.resolved = true;
      });
    } catch {
      /* may be suggested twice */
    }
  };
  // The same command works now: the code was fixed, not the command. Nothing to learn, and no pairing later.
  const same = open.filter((x) => x.command === cleaned);
  if (same.length) return resolve(same);
  const near = open.filter((x) => (st.bashCalls[agent] ?? 0) - x.call <= WINDOW);
  const f = near.at(-1);
  if (!f) return;
  // Several different commands failed: which one this answers is a guess.
  if (new Set(near.map((x) => x.command)).size > 1) return resolve(open);
  if (worked.filtered && !f.how) return;
  const failedCmd = parseCommand(f.command, f.error);
  if (!failedCmd || isTypo(failedCmd.base, worked.base) || isTransient(f.error)) return;
  // Only "how to run it" errors, or the same failure twice, are worth a lesson; a code bug is not.
  const overlap = (() => { const re = failedCmd.regex ? safeRegex(failedCmd.regex) : undefined; return !!re && testCapped(re, cleaned); })();
  if (!f.how && (f.count < 2 || overlap)) return;
  const regex = failedCmd.regex && overlap ? distinguish(failedCmd.regex, cleaned) : failedCmd.regex;
  let known = false;
  try {
    known = select(load(root).rules, { tool: "Bash", command: f.command }).some((m) => m.rule.kind === "lesson");
  } catch {
    /* suggest anyway */
  }
  resolve(open);
  if (known) return;
  const extra = `${regex ? `, commands ${JSON.stringify([regex])}` : ""}${worked.script ? `, anchors ${JSON.stringify([`package.json#scripts.${worked.script}`])}` : ""}`;
  return context(
    "PostToolUse",
    `never-say-it-twice: earlier \`${f.command}\` failed ("${f.error}") and \`${cleaned}\` worked. If this shows how this project really works (not a typo, a one-off, or a code bug you fixed), save it: remember with kind "lesson", source "failure", failure_command "${f.command}"${extra}, text like "Run \`${cleaned}\`; \`${f.command}\` fails here", why = the error. Otherwise ignore this.`,
  );
}
