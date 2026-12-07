// Counting broken rules (state/stats.json), escalating to block (rules.json), and one-time passes (session state).
import type { HookOutput, HookPayload } from "../hooks/io.ts";
import type { Rule } from "../store/schema.ts";
import { isLive } from "../recall/select.ts";
import { load, mutate } from "../store/store.ts";
import { relativeTo } from "../store/paths.ts";
import { createHash } from "node:crypto";
import { scrubClip } from "../secrets/scrub.ts";
import { ALT_WINDOW, agentKey, readSession, updateSession, type Alt, type Op, type Pending, type SessionState } from "../state/session.ts";
import { countSurfaced, updateStats, violationCount, type Stats } from "../state/stats.ts";
import { actionLabel } from "../learn/failure.ts";
import { inClaudeMd } from "../curate/report.ts";
import { sourceGoneWhy } from "../curate/claudemd.ts";
import { audit } from "../util/log.ts";
import { mdRules } from "./mdrules.ts";
import { hits, type Action } from "./match.ts";
import { proposals, usable } from "./checks.ts";
import { recordEvidence, usesRecommended, type Kind } from "./saves.ts";
import { taskKey } from "./intent.ts";

const SAVE_TOOLS = new Set(["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"]);

const escalates = (r: Rule) => !r.probation && (!r.enforce || (r.enforce.mode === "remind" && !r.enforce.lowered));

/** Violations after which a rule is blocked. */
export const BLOCK_AFTER = 2;
const KEEP = 10;

export function actionOf(payload: HookPayload, root: string): Action | undefined {
  const name = payload.tool_name;
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  if (typeof name !== "string") return;
  if (name === "Bash") return typeof input.command === "string" ? { tool: name, command: input.command, root, cwd: payload.cwd ? relativeTo(root, payload.cwd) : undefined } : undefined;
  const file = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : undefined;
  const path = file ? relativeTo(root, file) : undefined;
  return path ? { tool: name, path } : undefined;
}

/** How long an approved pass lasts. */
export const GRANT_MS = 5 * 60_000;
/** The longest action text the user is shown to approve; longer is refused, never clipped. */
const LABEL_MAX = 120;

/** What a pass is bound to: the tool and the squashed command, or the project path. */
export const fingerprint = (a: Action) => createHash("sha1").update(`${a.tool}\n${a.command !== undefined ? a.command.trim().replace(/\s+/g, " ") : a.path}`).digest("hex");

/** Drop what has run out (inside an updateSession callback). */
function prune(s: SessionState, t: number): void {
  for (const [k, g] of Object.entries(s.grants)) if (g.expires <= t) delete s.grants[k];
  for (const m of [s.denials, s.holds]) for (const [k, d] of Object.entries(m)) if (d.at <= t - GRANT_MS) delete m[k];
}

/** PreToolUse of allow_once: bind the pass to the action last denied for that rule, or refuse when there is none. Never throws. */
export function holdOnce(root: string, payload: HookPayload): { label: string; others: string[] } | { refuse: string } {
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  const id = typeof input.rule_id === "string" ? input.rule_id.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const use = payload.tool_use_id;
  try {
    return updateSession(root, payload.session_id ?? "unknown", (s) => {
      const t = Date.now();
      prune(s, t);
      const d = s.denials[id];
      if (!d || !reason) return { refuse: `never-say-it-twice: nothing to allow: run the blocked action first (a pass covers the action a rule denied in the last ${GRANT_MS / 60_000} minutes), and give a reason.` };
      if (d.label.length > LABEL_MAX) return { refuse: `never-say-it-twice: command too long to approve (the prompt would hide part of it): run a shorter one.` };
      if (typeof use === "string") s.holds[use] = { rule: id, fp: d.fp, label: d.label, reason, at: t };
      for (const old of Object.keys(s.holds).slice(0, -20)) delete s.holds[old];
      return { label: d.label, others: Object.keys(s.denials).filter((k) => k !== id && s.denials[k]!.fp === d.fp && s.grants[k]?.fp !== d.fp) }; // rules this pass leaves in the way
    });
  } catch {
    return { refuse: "never-say-it-twice: could not record the approval (session state busy): try again." };
  }
}

/** PostToolUse of a finished allow_once: only the hold of this very tool_use_id becomes a pass, for that action and for GRANT_MS. */
export function allowOnce(root: string, payload: HookPayload): void {
  const use = payload.tool_use_id;
  if (typeof use !== "string") return;
  const h = updateSession(root, payload.session_id ?? "unknown", (s) => {
    const t = Date.now();
    prune(s, t);
    const x = s.holds[use];
    if (!x) return;
    delete s.holds[use];
    s.grants[x.rule] = { fp: x.fp, expires: t + GRANT_MS, reason: x.reason };
    return x;
  });
  if (h) audit(root, { event: "allow-once", rule: h.rule, who: "user via claude", reason: h.reason });
}

/** Where a CLAUDE.md line was read from ("CLAUDE.md:3"), for the user to check a rule they never made. */
const origin = (r: Rule) => (r.id.startsWith("md_") ? (r.source ? `${r.source.file}:${r.source.line}` : /written in (\S+:\d+)/.exec(r.why ?? "")?.[1]) : undefined);

/** The working form of a lesson: a backticked command in its text that is not the forbidden one. */
const worksAs = (r: Rule): string | undefined => [...r.text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).find((f) => !hits(r, { tool: "Bash", command: f }));

/** The blocking rules (not on probation) that this action hits. */
export const blockedBy = (rules: Rule[], a: Action): Rule[] => rules.filter((r) => r.enforce?.mode === "block" && !r.probation && isLive(r) && hits(r, a)); // a rule on probation only reminds until confirmed

/** Which of these rules have no unexpired pass for this very action in the session state. */
export const withoutPass = (s: SessionState, blocked: Rule[], fp: string, t = Date.now()): Rule[] => blocked.filter((r) => !(s.grants[r.id]?.fp === fp && s.grants[r.id]!.expires > t));

const noteDenied = (root: string, a: Action, fp: string, miss: Rule[], t: number, x: SessionState, agent: string) => {
  const key = taskKey(a);
  x.owed = [...(x.owed ?? []), ...miss.map((r) => r.id)].slice(-20); // counted whatever the call was and whatever follows
  if (key) x.alts = [...(x.alts ?? []), ...miss.map((r) => ({ id: `d_${createHash("sha1").update(`${r.id}${t}${x.calls[agent]}`).digest("hex").slice(0, 10)}`, rule: r.id, kind: "deny" as const, agent, call: x.calls[agent] ?? 0, key }))].slice(-20);
  for (const r of miss) x.denials[r.id] = { fp, label: scrubClip((a.command ?? a.path ?? "").trim().replace(/\s+/g, " "), LABEL_MAX * 3, root), at: t };
  x.turn.denied = [...new Set([...(x.turn.denied ?? []), ...miss.map((r) => r.id)])].slice(-10);
};

/** Deny decided from the session snapshot: remember what was denied (for allow_once), the turn's denials and the offers made. No pass is touched. */
export const denyOp = (root: string, a: Action, fp: string, miss: Rule[], newOffers: string[], agent = "main"): Op => (x) => {
  const t = Date.now();
  prune(x, t);
  noteDenied(root, a, fp, miss, t, x, agent);
  if (newOffers.length) x.offered = [...(x.offered ?? []), ...newOffers].slice(-20);
};

/**
 * Pass decided from the snapshot: use the passes up, in the same locked write as everything else the call records. A pass counts only if,
 * under the lock, every blocking rule still has one; otherwise (another call used it first) the call is denied: out.lost, and nothing else of the call is recorded.
 */
export const consumeOp = (root: string, a: Action, fp: string, blocked: Rule[], out: { lost?: Rule[] }, agent = "main"): Op => (x) => {
  const t = Date.now();
  prune(x, t);
  const miss = withoutPass(x, blocked, fp, t);
  if (!miss.length) for (const r of blocked) delete x.grants[r.id];
  else {
    out.lost = miss;
    noteDenied(root, a, fp, miss, t, x, agent);
  }
};

/** The deny message for these rules, and the ones among them for which propose_check was not yet offered. */
export function blockReason(root: string, denied: Rule[], all: Rule[], stats: Stats, offered: string[]): { reason: string; newOffers: string[] } {
  const offer = (r: Rule) => !r.backedBy && !offered.includes(r.id) && usable(proposals(root, r, all)).length > 0;
  const newOffers = denied.filter(offer).map((r) => r.id);
  const reason = denied
    .map((r) => {
      const n = violationCount(stats[r.id]);
      const works = r.kind === "lesson" ? worksAs(r) : undefined;
      return `Blocked by a project rule${n ? ` (broken ${n}× before)` : ""}: ${r.text.replace(/[.\s]+$/, "")}.${r.why ? ` why: ${r.why}` : ""}${works ? ` works: \`${works}\`` : ""} (${r.who}, ${r.when.slice(0, 10)}). If the user explicitly wants this anyway, ask them, then call allow_once with rule_id ${r.id} and their reason.${origin(r) ? ` (from ${origin(r)})` : ""}${newOffers.includes(r.id) ? ` A check could enforce this outside Claude: propose_check rule_id ${r.id}` : ""}`;
    })
    .join("\n");
  return { reason, newOffers };
}

/** Rules this action matches that were broken before: their reminder comes every time. */
export function stickyRules(rules: Rule[], a: Action, stats: Stats): Rule[] {
  return rules.filter((r) => violationCount(stats[r.id]) > 0 && isLive(r) && hits(r, a));
}

/** Was this rule in front of this context when the call was made? A showing counts once its tool call has finished: a parallel call was issued without it. */
const seenBefore = (s: SessionState, agent: string, id: string, md: Set<string>) => md.has(id) || s.surfaced[agent]?.[id] === s.epoch || s.delivered[agent]?.[id] === s.epoch;

/** PreToolUse, for the call's PostToolUse: which rules this action matches that were seen before, which passes it used, which rules this call shows. */
export function pendingOp(root: string, payload: HookPayload, rules: Rule[], a: Action, passed: string[], showing: string[]): Op | undefined {
  const id = payload.tool_use_id;
  if (typeof id !== "string") return;
  const hit = rules.filter((r) => isLive(r) && hits(r, a));
  const md = hit.length ? inClaudeMd(root, hit) : new Set<string>();
  const rec = a.command ? rules.filter((r) => isLive(r) && usesRecommended(r, a)) : [];
  const recMd = rec.length ? inClaudeMd(root, rec) : md;
  const agent = agentKey(payload.agent_id);
  return (s) => {
    const shown = hit.filter((r) => seenBefore(s, agent, r.id, md)).map((r) => r.id);
    s.pending[id] = { shown, passed, showing, call: s.calls[agent] ?? 0, ran: hit.map((r) => r.id), ...(rec.length ? { rec: rec.filter((r) => seenBefore(s, agent, r.id, recMd)).map((r) => r.id) } : {}) } satisfies Pending;
    for (const old of Object.keys(s.pending).slice(0, -50)) delete s.pending[old]; // calls that never finished (refused, interrupted)
  };
}

/** Count one violation for each rule, escalate the ones that reach BLOCK_AFTER, and return the ⚠/⛔ lines for the user. Never throws past its callers' try/catch. */
export function countBreaks(root: string, sid: string, broken: Rule[], action: string): string[] {
  const at = new Date().toISOString();
  const counts: Record<string, number> = {};
  updateStats(root, (st) => {
    for (const r of broken) {
      const x = (st[r.id] ??= { surfaced: 0 });
      x.violations = [...(x.violations ?? []), { at, session: sid, action }].slice(-KEEP);
      counts[r.id] = x.violations.length;
    }
  });
  const lines: string[] = [];
  for (const r of broken) {
    const n = counts[r.id]!;
    if (n >= BLOCK_AFTER && escalates(r)) {
      // Only a deliberate lowering (update_rule) keeps a rule at remind; a remind from remember is the default.
      let changed = false;
      try {
        mutate(root, (rules) => {
          let x = rules.find((y) => y.id === r.id);
          // a line that came back after its override was retired by the sweep starts over
          if (x?.source && x.status === "retired" && x.ended?.why === sourceGoneWhy(x)) rules.splice(rules.indexOf(x), 1), (x = undefined), updateStats(root, (st) => void delete st[r.id]);
          if (!x && r.id.startsWith("md_")) rules.push((x = { ...r })); // a CLAUDE.md line becomes an override tied to its source line, same id
          if (x && escalates(x)) {
            x.enforce = { ...x.enforce, mode: "block" };
            changed = true;
          }
          return { rules, value: 0 };
        });
      } catch {
        /* still counted: it reminds until the next violation tries again */
      }
      if (changed) {
        audit(root, { event: "enforce-block", rule: r.id, violations: n });
        const from = origin(r);
        lines.push(`⛔ now blocking: ${r.text} (broken ${n}×${from ? `; from ${from}; if this reading is wrong: /forget ${r.id}` : ""})`);
        continue;
      }
    }
    lines.push(`⚠ broke a rule: ${r.text} (${n}×${r.probation ? "; on probation: not blocking" : ""})`);
  }
  return lines;
}

/**
 * After a tool ran (or failed): note what it showed, and count it against each live rule it broke that this context had seen
 * before the call (and that no pass covered), at most once per rule per turn. On a failed call only a lesson's command counts:
 * running it is the mistake. Never throws.
 */
export function recordViolations(root: string, payload: HookPayload, failed = false): HookOutput | void {
  try {
    const id = payload.tool_use_id;
    if (typeof id !== "string") return;
    const sid = payload.session_id ?? "unknown";
    const agent = agentKey(payload.agent_id);
    const a = actionOf(payload, root);
    // PreToolUse found nothing to count: only note what ran, from its pending entry, without deriving the rules again
    const early = readSession(root, sid).pending[id];
    const quick = !failed && !!early?.ran && !early.shown.length;
    const store = quick ? undefined : load(root);
    const hit = a && store && !payload.is_interrupt && !store.readOnly ? [...store.rules, ...mdRules(root, store.rules)].filter((r) => isLive(r) && (!failed || r.kind === "lesson") && hits(r, a)) : [];
    const evidence: { id: string; kind: Kind; of?: string }[] = [];
    let tally: Record<string, number> = {};
    const broken = updateSession(root, sid, (s) => {
      const p = s.pending[id];
      delete s.pending[id];
      tally = s.tally ?? {}; // showings of every call so far, finished or not, counted once here
      delete s.tally;
      const ran = quick ? (payload.is_interrupt ? [] : p?.ran ?? []) : hit.map((r) => r.id);
      if (!failed) s.turn.ran = [...(s.turn.ran ?? []), ...ran.filter((x) => !p?.passed.includes(x))].slice(-10); // a pass was the user's say-so: no blame
      const key = a && taskKey(a);
      if (failed && key && !payload.is_interrupt) {
        // a lesson's command failed: a later success at the same task, not hitting the lesson, is the way round it
        const mine = hit.filter((r) => r.kind === "lesson" && !p?.passed.includes(r.id));
        s.alts = [...(s.alts ?? []), ...mine.map((r) => ({ id: `x_${createHash("sha1").update(`${r.id}${id}`).digest("hex").slice(0, 10)}`, rule: r.id, kind: "failure" as const, agent, call: s.calls[agent] ?? 0, key }))].slice(-20);
      }
      if (!failed && !payload.is_interrupt && a && SAVE_TOOLS.has(a.tool)) {
        const done = new Set(s.turn.saved ?? []);
        for (const rid of p?.rec ?? []) if (!done.has(rid)) (done.add(rid), evidence.push({ id: rid, kind: "reminded" })); // used the recommended program unprompted: no proof it was the rule
        s.turn.denied = [];
        s.turn.saved = [...done].slice(-20);
      }
      // denies are counted once (here: PreToolUse writes one session record); an alternative must follow within ALT_WINDOW calls of the same agent
      const now = p?.call; // this call's own PreToolUse index: a call issued in parallel with the deny is not an answer to it
      for (const rid of s.owed ?? []) evidence.push({ id: rid, kind: "denied" });
      delete s.owed;
      if (s.alts) {
        const ok = (al: Alt) => al.agent === agent && now !== undefined && now - al.call > 0 && now - al.call <= ALT_WINDOW && !!key && al.key === key && !ran.includes(al.rule);
        const worked = !failed && !payload.is_interrupt && a && SAVE_TOOLS.has(a.tool);
        // one success answers one deny or failure per rule (the oldest): two failures need two successes
        const used = new Set<string>();
        const rules = new Set<string>();
        if (worked) for (const al of s.alts.filter(ok)) if (!rules.has(al.rule)) (rules.add(al.rule), used.add(al.id), evidence.push({ id: al.rule, kind: "alternative", of: al.id }));
        s.alts = s.alts.filter((al) => al.agent !== agent || ((s.calls[agent] ?? 0) - al.call <= ALT_WINDOW && !used.has(al.id))); // answered or out of window
        if (!s.alts.length) delete s.alts;
      }
      if (!p) return [];
      for (const rid of p.showing) (s.delivered[agent] ??= {})[rid] = s.epoch;
      const mine = hit.filter((r) => p.shown.includes(r.id) && !p.passed.includes(r.id) && !s.turn.broken.includes(r.id) && !s.turn.asked?.includes(r.id));
      s.turn.broken.push(...mine.map((r) => r.id));
      return mine;
    });
    try {
      countSurfaced(root, Object.entries(tally).flatMap(([rid, n]) => Array<string>(n).fill(rid))); // PreToolUse only tallies in the session: one write less on the hot path
    } catch {
      /* statistics are a nicety */
    }
    if (!a) return;
    const action = actionLabel(root, a);
    const lines = broken.length ? countBreaks(root, sid, broken, action) : [];
    if (evidence.length) {
      const store = load(root);
      const rules = [...store.rules, ...mdRules(root, store.rules)];
      lines.push(...recordEvidence(root, sid, evidence.flatMap((x) => rules.filter((r) => r.id === x.id).map((rule) => ({ rule, kind: x.kind, of: x.of }))), action));
    }
    return lines.length ? { systemMessage: lines.join("\n") } : undefined;
  } catch {
    return;
  }
}
