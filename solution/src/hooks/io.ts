// Hook plumbing: read the payload, run the handler, print the answer. Never breaks the session:
// any error or timeout ends in exit 0 with no output, as if the plugin were not there.
import { audit } from "../util/log.ts";
import { projectRoot } from "../store/paths.ts";
import { updateSession } from "../state/session.ts";
import { memoOn } from "../util/memo.ts";
import { setDeadline } from "../store/lock.ts";
import { contextFor, scrubClip, scrubDeep } from "../secrets/scrub.ts";

export type HookPayload = {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  permission_mode?: string;
  agent_id?: string;
  [k: string]: unknown;
};

export type HookOutput = Record<string, unknown>;
export type Handler = (payload: HookPayload, root: string) => HookOutput | void | Promise<HookOutput | void>;

/** What a hook may spend waiting for locks and writing: well inside the 1.5 s the process allows itself. */
const HOOK_BUDGET_MS = 1_200;

/** Most context we inject per event: small on purpose. */
export const CONTEXT_CAP = 4_000;

export function context(event: string, text: string): HookOutput {
  const t = scrubClip(text, CONTEXT_CAP, projectRoot(), "\n…(more omitted)");
  return { hookSpecificOutput: { hookEventName: event, additionalContext: t } };
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const metered = new WeakSet<object>();
/** The handler already counted this answer in its own session write. */
export const markMetered = (out: HookOutput) => void metered.add(out);

/** Count what this answer puts into the session's context, for the budget. */
function meter(root: string, payload: HookPayload, out: HookOutput): void {
  const c = (out.hookSpecificOutput as { additionalContext?: unknown } | undefined)?.additionalContext;
  if (typeof c !== "string" || !c) return;
  try {
    updateSession(root, payload.session_id ?? "unknown", (s) => {
      s.injected.chars += c.length;
      s.injected.events++;
    });
  } catch {
    /* the meter is a nicety */
  }
}

/** Pure core, for tests: payload text in, stdout text out. */
export async function handle(raw: string, handler: Handler): Promise<string> {
  let payload: HookPayload;
  try {
    payload = raw.trim() ? (JSON.parse(raw) as HookPayload) : {};
  } catch {
    return "";
  }
  const root = projectRoot(payload.cwd);
  setDeadline(Date.now() + HOOK_BUDGET_MS); // every lock wait draws on the same budget
  memoOn(true);
  try {
    const raw = await handler(payload, root);
    // Everything a hook says (context, system message, deny reason) is scrubbed here, whatever built it. Claude still gets the message.
    const out = raw && scrubDeep(raw, contextFor(root), [], true);
    if (out && !metered.has(raw as object)) meter(root, payload, out);
    return out ? JSON.stringify(out) : "";
  } catch (e) {
    audit(root, { event: "hook-error", hook: payload.hook_event_name, error: scrubClip(String((e as Error)?.message ?? e), 300, root, "") });
    return "";
  } finally {
    setDeadline(Infinity);
    memoOn(false);
  }
}

export async function runHook(handler: Handler, budgetMs = 1_500): Promise<void> {
  const timer = setTimeout(() => process.exit(0), budgetMs);
  timer.unref();
  try {
    const out = await handle(await readStdin(), handler);
    if (out) process.stdout.write(out + "\n");
  } catch {
    /* never fail the session */
  }
  process.exit(0);
}
