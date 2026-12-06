// A Bash call finished. If it failed, remember how (and say so when it keeps happening); if it worked,
// see whether it is the way round an earlier failure, and let Claude decide whether that is a lesson.
import { context, type Handler, type HookPayload, type HookOutput } from "./io.ts";
import { responseText } from "./post-tool.ts";
import { INSPECTION, isTransient, isTypo, parseCommand, squash } from "../learn/command.ts";
import { keyLine, readLog, recordFailure, signature } from "../learn/failure.ts";
import { isLive, select } from "../recall/select.ts";
import { load } from "../store/store.ts";
import { agentKey, readSession, updateSession } from "../state/session.ts";
import { contextFor, scrub } from "../secrets/scrub.ts";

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

/** The exit code, from a field or from the "Exit code N" line Claude Code puts first. Unverified shapes: be tolerant. */
export function exitCodeOf(resp: unknown): number | undefined {
  if (resp && typeof resp === "object" && !Array.isArray(resp)) {
    const o = resp as Record<string, unknown>;
    for (const k of ["exitCode", "exit_code", "returncode", "returnCode", "code"]) if (typeof o[k] === "number") return o[k];
  }
  const m = /^\s*(?:error:\s*)?exit code:?\s*(\d+)/i.exec(bashText(resp));
  return m ? Number(m[1]) : undefined;
}

const commandOf = (p: HookPayload) => {
  const c = (p.tool_input as Record<string, unknown> | undefined)?.command;
  return typeof c === "string" ? c : undefined;
};

/** PostToolUse on Bash: a non-zero exit is a failure, anything else a success. */
export const bashDone: Handler = (payload, root) => {
  const resp = payload.tool_response;
  if (resp && typeof resp === "object" && (resp as Record<string, unknown>).interrupted === true) return;
  const code = exitCodeOf(resp);
  return code ? failed(payload, root, bashText(resp), code) : succeeded(payload, root);
};

/** PostToolUseFailure on Bash: `error` holds the text. */
export const bashFailed: Handler = (payload, root) => {
  const err = typeof payload.error === "string" ? payload.error : responseText(payload.error);
  return failed(payload, root, err, exitCodeOf(err));
};

function failed(payload: HookPayload, root: string, errorText: string, code: number | undefined): HookOutput | void {
  const command = commandOf(payload);
  if (!command || payload.is_interrupt || code === 130 || code === 143) return;
  const parsed = parseCommand(command);
  if (!parsed || INSPECTION.has(parsed.base)) return;

  const ctx = contextFor(root);
  const scrubbed = squash(scrub(command, ctx).text).slice(0, 300);
  const error = keyLine(scrub(errorText, ctx).text);
  const sig = signature(parsed.program, error);
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);

  // What to tell Claude comes first; keeping the books must never get in the way.
  let out: HookOutput | undefined;
  let note = false;
  let count = 1;
  try {
    const rules = load(root).rules;
    const prior = readLog(root)[sig];
    count = (prior?.count ?? 0) + 1;
    const lessons = select(rules, { tool: "Bash", command }).map((m) => m.rule).filter((r) => r.kind === "lesson");
    const linked = !!prior?.lessonId && rules.some((r) => r.id === prior.lessonId && isLive(r));
    if (lessons.length) {
      out = context("PostToolUse", `never-say-it-twice: a saved lesson applies here: ${lessons.map((l) => l.text).join(" | ")}`);
    } else if (count >= 2 && !linked && !readSession(root, sid).noted.includes(`${agent}:${sig}`)) {
      note = true;
      out = context(
        "PostToolUse",
        `never-say-it-twice: \`${scrubbed}\` has failed ${count} times in this project with the same error ("${error}"). When you find the way that works, save it with remember (kind lesson, source failure).`,
      );
    }
  } catch {
    /* no lookup, no note */
  }
  try {
    recordFailure(root, sig, scrubbed, error);
  } catch {
    /* the log is a nicety */
  }
  try {
    updateSession(root, sid, (s) => {
      const list = (s.failures[agent] ??= []);
      list.push({ command: scrubbed, program: parsed.program, base: parsed.base, family: parsed.family, sig, error, regex: parsed.regex, call: s.calls[agent] ?? 0, at: new Date().toISOString() });
      s.failures[agent] = list.slice(-10);
      if (note) s.noted.push(`${agent}:${sig}`);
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
  const st = readSession(root, sid);
  const f = [...(st.failures[agent] ?? [])].reverse().find((x) => !x.resolved);
  const worked = parseCommand(command);
  if (!f || !worked) return;

  const resolve = () => {
    try {
      updateSession(root, sid, (s) => {
        const hit = s.failures[agent]?.find((x) => x.sig === f.sig && x.at === f.at);
        if (hit) hit.resolved = true;
      });
    } catch {
      /* may be suggested twice */
    }
  };
  const scrubbed = squash(scrub(command, contextFor(root)).text).slice(0, 300);
  // The same command works now: the code was fixed, not the command. Nothing to learn, and no pairing later.
  if (scrubbed === f.command) return resolve();
  const near = (st.calls[agent] ?? 0) - f.call <= WINDOW;
  if (!near || worked.family !== f.family || isTypo(f.base, worked.base) || isTransient(f.error)) return;
  let known = false;
  try {
    known = select(load(root).rules, { tool: "Bash", command: f.command }).some((m) => m.rule.kind === "lesson");
  } catch {
    /* suggest anyway */
  }
  resolve();
  if (known) return;
  return context(
    "PostToolUse",
    `never-say-it-twice: earlier \`${f.command}\` failed ("${f.error}") and \`${scrubbed}\` worked. If this shows how this project really works (not a typo, a one-off, or a code bug you fixed), save it: remember with kind "lesson", source "failure", failure_command "${f.command}", commands ${JSON.stringify([f.regex])}, text like "Run \`${scrubbed}\`; \`${f.command}\` fails here", why = the error. Otherwise ignore this.`,
  );
}
