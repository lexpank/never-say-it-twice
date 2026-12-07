// MCP tools: the structured way to write and read project memory. Each returns short plain text.
import { load, mutate, newId, writeLife } from "../store/store.ts";
import { MAX_PATTERN, patternProblem, safeRegex, testCapped } from "../enforce/saferegex.ts";
import { audit } from "../util/log.ts";
import { readLife } from "../store/lifestate.ts";
import type { Enforce, Expiry, Kind, Rule, Scope, Who } from "../store/schema.ts";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { matchesAny, normPath } from "../recall/glob.ts";
import { relInside, relativeTo } from "../store/paths.ts";
import { deriveTopics, words } from "../recall/topics.ts";
import { contextFor, MARK, mostlySecret, scrub, scrubDeep } from "../secrets/scrub.ts";
import { cleanCommand, updateLog, type FailureEntry } from "../learn/failure.ts";
import { describeExpiry, describeScope } from "../recall/format.ts";
import { anchorMissing, deriveAnchors, existingAnchors, fixedPrefix } from "../lifecycle/anchors.ts";
import { branchTips, defaultBranch, hasGit, newG } from "../lifecycle/git.ts";
import { mergeState, staleBlock, sweep } from "../lifecycle/sweep.ts";
import { matchOf } from "../enforce/match.ts";
import { notEnforceable, renderTable } from "../enforce/actions.ts";
import { proposals, usable } from "../enforce/checks.ts";
import { dryRun } from "../enforce/dryrun.ts";
import { mdRules } from "../enforce/mdrules.ts";
import { isLive } from "../recall/select.ts";
import { injectedStats, MAX_SESSION_CHARS } from "../state/session.ts";
import { recordEvidence } from "../enforce/saves.ts";
import { backedNote, sha, verifyBacked } from "../enforce/proof.ts";
import { readStats, updateStats, violationCount } from "../state/stats.ts";
import { conflictsSection, curate as curateReport, RETIRE_AFTER_DAYS } from "../curate/report.ts";

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, root: string) => ToolResult;
};

export const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

const ABSOLUTE = /\b(never ever|under no circumstances|must never|do not ever|don'?t ever|absolutely (never|not))\b/i;

class InputError extends Error {}

const str = (v: unknown, name: string, required = false): string | undefined => {
  if (v === undefined || v === null || v === "") {
    if (required) throw new InputError(`${name} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new InputError(`${name} must be text`);
  return v.trim();
};
const strList = (v: unknown, name: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  const arr = typeof v === "string" ? [v] : v;
  if (!Array.isArray(arr) || !arr.every((x) => typeof x === "string")) throw new InputError(`${name} must be a list of text`);
  const out = arr.map((x) => x.trim()).filter(Boolean);
  return out.length ? out : undefined;
};

/**
 * Project-relative globs. Only the fixed part before the first wildcard is resolved against the root (so ".." and
 * absolute paths are handled by node:path); the wildcard part is kept as written.
 */
function cleanPaths(paths: string[] | undefined, root: string): string[] | undefined {
  return paths?.map((p) => {
    const raw = p.replace(/\\/g, "/");
    const wild = raw.search(/[*?{[]/);
    const fixed = wild < 0 ? raw : raw.slice(0, raw.lastIndexOf("/", wild) + 1);
    const rest = wild < 0 ? "" : raw.slice(fixed.length);
    if (rest.split("/").includes("..")) throw new InputError(`path ${p} must stay inside the project`);
    const rel = relInside(root, fixed || ".");
    if (rel === undefined) {
      // An absolute path or one climbing out with ".." is outside; say which.
      throw new InputError(isAbsolute(raw) ? `path ${p} is outside this project` : `path ${p} must stay inside the project`);
    }
    const out = [rel, rest].filter(Boolean).join("/");
    if (!out) throw new InputError(`path ${p} must name a file or folder inside the project`);
    return fixed.endsWith("/") && !rest && !out.endsWith("/") ? out + "/" : out;
  });
}

function checkRegexes(list: string[] | undefined): string[] | undefined {
  for (const c of list ?? []) {
    const why = patternProblem(c);
    if (why) throw new InputError(`command pattern ${JSON.stringify(c.slice(0, 80))} is refused: ${why}. Use a plain, simple regular expression (at most ${MAX_PATTERN} characters, no backreferences, no nested quantifiers like (a+)+).`);
  }
  return list;
}

/** Anchors as project-relative paths (with their #fragment); one that holds a secret is dropped, never stored. */
function cleanAnchors(list: string[] | undefined, root: string): string[] | undefined {
  const ctx = contextFor(root);
  return list
    ?.map((a) => {
      const [file, ...frag] = a.split("#");
      return [cleanPaths([file!], root)![0]!.replace(/\/+$/, ""), ...frag].join("#");
    })
    .filter((a) => scrub(a, ctx).text === a);
}

/** A value from .env in free text is refused, not half-kept. The variable name is safe to say; the value never is. */
const knownRefusal = (name: string, tool: string) =>
  `Not stored: that text contains a value from .env (${name}). Restate the rule naming the variable, e.g. 'use $${name}', and call ${tool} again. Nothing was changed.`;

/** The flag this checkout's sweep set on a rule (state/lifecycle.json) is cleared: the rule applies again. */
function unstale(root: string, id: string): void {
  const life = readLife(root);
  if (!life.stale[id]) return;
  delete life.stale[id];
  try {
    writeLife(root, life);
  } catch {
    /* the next sweep decides again */
  }
}

function parseExpiry(v: unknown, root: string): Expiry | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object") throw new InputError("expires must be an object");
  const e = v as Record<string, unknown>;
  switch (e.type) {
    case "date": {
      const at = str(e.at, "expires.at", true)!;
      if (Number.isNaN(Date.parse(at))) throw new InputError("expires.at must be a date like 2026-12-20");
      return { type: "date", at };
    }
    case "until-merged": {
      // base: where the default branch is now. A branch with no commits beyond it has no work yet, so it is not "merged".
      const g = newG(root);
      const def = hasGit(g) ? defaultBranch(g) : undefined;
      return { type: "until-merged", branch: str(e.branch, "expires.branch", true)!, ...(def ? { base: def.sha } : {}) };
    }
    case "until-file-gone":
      return { type: "until-file-gone", path: cleanPaths([str(e.path, "expires.path", true)!], root)![0]! };
    case "manual":
      return { type: "manual" };
    default:
      throw new InputError("expires.type must be date, until-merged, until-file-gone or manual");
  }
}

/** enforce as given: {mode, match?}; paths are made project-relative, commands must be valid regexes. */
function parseEnforce(v: unknown, root: string): Partial<Enforce> | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object") throw new InputError("enforce must be an object");
  const e = v as Record<string, unknown>;
  if (e.mode !== undefined && e.mode !== "remind" && e.mode !== "block") throw new InputError("enforce.mode must be remind or block");
  const m = (e.match ?? {}) as Record<string, unknown>;
  const tools = strList(m.tools, "enforce.match.tools");
  const bad = notEnforceable(tools);
  if (bad.length) throw new InputError(`enforce.match.tools: ${bad.join(", ")} cannot be enforced. A rule can only block these:\n${renderTable()}`);
  const paths = cleanPaths(strList(m.paths, "enforce.match.paths"), root);
  const commands = checkRegexes(strList(m.commands, "enforce.match.commands"));
  const match = tools || paths || commands ? { ...(tools ? { tools } : {}), ...(paths ? { paths } : {}), ...(commands ? { commands } : {}) } : undefined;
  return { ...(e.mode ? { mode: e.mode } : {}), ...(match ? { match } : {}) };
}

/** Blocking needs something to block: say so rather than save a rule that never fires. */
function needMatch(r: Rule): void {
  const m = matchOf(r);
  if (r.enforce?.mode === "block" && !(m?.commands?.length || m?.paths?.length || m?.tools?.some((t) => t !== "Bash")))
    throw new InputError("nothing to block: this rule names no forbidden action. Give enforce.match with the forbidden form (paths, or commands regexes), or word the rule as a clear negative (\"never edit docs/generated/\", \"not X\"). A scope only says where the rule is shown.");
}

/** A changed enforce starts the count again, so a lowered rule is not blocked again by old violations. */
function resetViolations(root: string, id: string): void {
  try {
    updateStats(root, (s) => void (s[id] && delete s[id].violations));
  } catch {
    /* the old count stays */
  }
}

const ENFORCE_PROP = {
  type: "object",
  description: "Back the rule with a check. mode block: refuse the forbidden action (the user can allow it once). mode remind: only remind (remember: the default, the plugin escalates to block by itself after 2 breaks; update_rule: lowers the rule so it never escalates). match: the forbidden action (tools, paths globs, commands regexes); derived from the rule's scope when omitted. Use block only when the user asks for it.",
  properties: {
    mode: { type: "string", enum: ["remind", "block"] },
    match: {
      type: "object",
      properties: { tools: { type: "array", items: { type: "string" } }, paths: { type: "array", items: { type: "string" } }, commands: { type: "array", items: { type: "string" } } },
    },
  },
};

const KINDS: Kind[] = ["decision", "constraint", "preference", "lesson"];
// Two texts are "the same rule" when only case, punctuation and spacing differ.
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();

export function ruleLine(r: Rule): string {
  const exp = describeExpiry(r);
  return `[${r.id}] ${r.text} · ${describeScope(r)}${exp ? ` · ${exp}` : ""}`;
}

const SCOPE_PROPS = {
  paths: { type: "array", items: { type: "string" }, description: "Globs relative to the project root where the rule applies, e.g. src/pages/checkout/** . Omit for the whole project." },
  tools: { type: "array", items: { type: "string" }, description: "Only for these tools, e.g. Edit, Write, Bash." },
  commands: { type: "array", items: { type: "string" }, description: "Regular expressions matched against Bash commands, e.g. \\bnpm (install|i)\\b ." },
  topics: { type: "array", items: { type: "string" }, description: "Keywords that should bring the rule up when the user mentions them. Derived automatically when omitted." },
  expires: {
    type: "object",
    description: "When the rule stops applying. Put conditions like 'until X' here, not in text.",
    properties: {
      type: { type: "string", enum: ["date", "until-merged", "until-file-gone", "manual"] },
      at: { type: "string", description: "for date: YYYY-MM-DD" },
      branch: { type: "string", description: "for until-merged: the branch whose merge ends the rule" },
      path: { type: "string", description: "for until-file-gone: the file whose removal ends the rule" },
    },
    required: ["type"],
  },
};

const remember: Tool = {
  name: "remember",
  description:
    "Save a lasting project rule, decision, preference or lesson so later sessions know it. Call this when the user states something that should hold beyond the current task (\"from now on…\", \"never…\", \"don't touch X until Y\", \"we use pnpm because…\") or explains why something must be done a certain way. Call it even when you also edit CLAUDE.md: memory keeps who, when and why, and scope/expiry; a rule that matches a CLAUDE.md line is kept as its record and is not shown twice. Do NOT call it for one-off instructions about the current task. Write text as a short imperative instruction. Use the narrowest scope that fits: paths for a folder or file, commands for a shell command. Put any 'until …' condition into expires. Include the reason in why when the user gave one or it is clear from the conversation. Set enforce only when the user asks for a hard block (mode block) or to name the forbidden form (match); otherwise omit it, the plugin escalates by itself. Never include secrets: say where a secret lives instead (e.g. 'the key is in .env as STRIPE_KEY').",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "The rule as a short instruction, one or two sentences." },
      why: { type: "string", description: "The reason behind it, in the user's words if they gave one." },
      source: { type: "string", enum: ["user", "claude", "failure"], description: "user = the user said it (default); claude = you inferred it; failure = learned from a failed command (kind defaults to lesson)." },
      failure_command: { type: "string", description: "For source failure: the command that failed, as given in the hint." },
      kind: { type: "string", enum: KINDS },
      anchors: { type: "array", items: { type: "string" }, description: "Things whose disappearance makes the rule stale, e.g. package.json#scripts.test:unit ." },
      ...SCOPE_PROPS,
      enforce: ENFORCE_PROP,
      replaces: { type: "array", items: { type: "string" }, description: "Ids of older rules this one replaces." },
    },
    required: ["text"],
    additionalProperties: false,
  },
  handler(args, root) {
    const textIn = str(args.text, "text", true)!;
    const why = str(args.why, "why");
    const who: Who = args.source === "claude" || args.source === "failure" ? args.source : "user";
    let kind: Kind = KINDS.includes(args.kind as Kind) ? (args.kind as Kind) : who === "failure" ? "lesson" : "decision";
    const failureCommand = str(args.failure_command, "failure_command");
    const paths = cleanPaths(strList(args.paths, "paths"), root);
    const tools = strList(args.tools, "tools");
    const commands = checkRegexes(strList(args.commands, "commands"));
    const scope: Scope = { ...(paths ? { paths } : {}), ...(tools ? { tools } : {}), ...(commands ? { commands } : {}) };
    if (!KINDS.includes(args.kind as Kind) && kind === "decision" && matchOf({ kind: "constraint", text: textIn, scope } as Rule)) kind = "constraint"; // no kind given, but the text clearly forbids something
    const givenTopics = strList(args.topics, "topics")?.map((t) => t.toLowerCase());
    const topics = givenTopics ?? deriveTopics(textIn, paths);
    if (topics.length) scope.topics = topics;
    const expires = parseExpiry(args.expires, root);
    const enf = parseEnforce(args.enforce, root);
    let enforce: Enforce | undefined = enf && { mode: enf.mode ?? "remind", ...(enf.match ? { match: enf.match } : {}) };
    if (enforce) needMatch({ kind, text: textIn, scope, enforce } as Rule);
    // A user's absolute wording blocks from the start, when a forbidden form can be derived.
    const absolute = !enforce && who === "user" && ABSOLUTE.test(textIn) && !!matchOf({ kind, text: textIn, scope } as Rule);
    if (absolute) enforce = { mode: "block" };
    // The forbidden form read from the text is stored, so rules.json and the dry run show what is enforced. A lesson keeps its failing command in its scope.
    const derived = enforce?.match || kind === "lesson" ? undefined : matchOf({ kind, text: textIn, scope } as Rule);
    const stored: Enforce | undefined = derived ? { mode: enforce?.mode ?? "remind", match: derived, derived: true } : enforce;
    const replaces = strList(args.replaces, "replaces") ?? [];
    // Only what exists now is recorded: a typo or a planned file must not make the rule "stale" later.
    const anchors = deriveAnchors(root, textIn, paths, cleanAnchors(strList(args.anchors, "anchors"), root));
    const waits = expires?.type === "until-merged" && branchTips(newG(root))?.has(expires.branch) === false ? expires.branch : undefined;

    const res = mutate(root, (rules) => {
      const now = new Date().toISOString();
      const same = rules.find((r) => (r.status === "active" || r.status === "stale") && norm(r.text) === norm(textIn));
      // remember is auto-approved: it may not weaken a rule that blocks or overrides a CLAUDE.md line (update_rule and forget ask the user)
      const firm = (r: Rule) => r.enforce?.mode === "block" || r.id.startsWith("md_");
      const guarded = [same && enforce && stored?.mode !== "block" && firm(same) ? same.id : "", ...rules.filter((r) => replaces.includes(r.id) && (r.status === "active" || r.status === "stale") && firm(r)).map((r) => r.id)].filter(Boolean);
      if (guarded.length) throw new InputError(`${guarded.join(", ")} blocks or overrides a CLAUDE.md line: remember will not lower or replace it. Use update_rule or forget (the user is asked).`);
      if (same) {
        if (same.status === "stale") {
          same.status = "active";
          delete same.ended;
        }
        // Merge: only what this call names changes; the rest of the earlier scope, why and expiry stay.
        if (why) same.why = why;
        if (paths) same.scope.paths = paths;
        if (tools) same.scope.tools = tools;
        if (commands) same.scope.commands = commands;
        if (givenTopics) same.scope.topics = givenTopics;
        if (expires) same.expires = expires;
        if (anchors.length) same.anchors = anchors;
        if (enforce) same.enforce = stored;
        if (who === "user") delete same.probation; // the user saying it again confirms it
        return { rules, value: { id: same.id, updated: true, replaced: [] as string[], unknown: [] as string[] } };
      }
      const id = newId();
      const replaced: string[] = [];
      for (const r of rules) {
        if (replaces.includes(r.id) && r.status === "active") {
          r.status = "superseded";
          r.supersededBy = id;
          r.ended = { at: now, why: `replaced by ${id}` };
          replaced.push(r.id);
        }
      }
      const unknown = replaces.filter((x) => !rules.some((r) => r.id === x));
      const rule: Rule = {
        id,
        text: textIn,
        ...(why ? { why } : {}),
        who,
        when: now,
        kind,
        scope,
        ...(anchors.length ? { anchors } : {}),
        ...(expires ? { expires } : {}),
        ...(stored ? { enforce: stored } : {}),
        status: "active",
        ...(replaced.length ? { supersedes: replaced } : {}),
        ...(who !== "user" ? { probation: true } : {}),
      };
      return { rules: [...rules, rule], value: { id, updated: false, replaced, unknown } };
    });
    if (res.known[res.value.id]) return text(knownRefusal(res.known[res.value.id]!, "remember"), true);
    if (res.rejected.includes(res.value.id))
      return text(
        "Not stored: it looked like a secret. Project memory never keeps secrets. Store where to find it instead, e.g. 'the API key is in .env as STRIPE_KEY'.",
        true,
      );
    const saved = res.rules.find((r) => r.id === res.value.id)!;
    if (res.value.updated) unstale(root, saved.id); // saying it again confirms it; the next sweep flags it again if still wrong
    if (who === "failure") linkFailure(root, saved, failureCommand);
    const lines = [`${res.value.updated ? "already remembered, updated" : "remembered"} ${ruleLine(saved)}`];
    if (saved.text.includes(MARK)) lines.push("Part of it looked like a secret and was removed before saving.");
    if (waits) lines.push(`Branch ${waits} doesn't exist yet; the rule waits for it.`);
    if (!saved.why) lines.push(`No reason recorded. If the user gives one, call update_rule with id ${saved.id} and why.`);
    if (res.value.replaced.length) lines.push(`Replaced: ${res.value.replaced.join(", ")}.`);
    if (res.value.unknown.length) lines.push(`Unknown ids, not replaced: ${res.value.unknown.join(", ")}.`);
    // A merge into an existing rule is not new wording, so only a fresh rule is checked for collisions.
    const clash = res.value.updated ? "" : conflictsSection(root, saved.id, saved.text, saved.why, res.rules.filter((r) => r.id !== saved.id));
    if (clash) lines.push(clash);
    lines.push(...dryRun(root, saved));
    if (saved.probation) lines.push(`On probation: it reminds but will not block until the user confirms it (update_rule id ${saved.id} confirm true) or, for a lesson, the way round the failure works twice.`);
    if (absolute && !res.value.updated && !saved.probation) lines.push("⛔ blocking from the start (worded as absolute)");
    lines.push("Tell the user in one short line what you remembered.");
    return text(lines.join("\n"));
  },
};

/** Tie the failure log's entries to the lesson, so a repeat of the failure is not called "new" again. Best effort. */
function linkFailure(root: string, lesson: Rule, failureCommand: string | undefined): void {
  try {
    const wanted = failureCommand && cleanCommand(root, failureCommand);
    const regexes = (lesson.scope.commands ?? []).flatMap((c) => safeRegex(c) ?? []);
    updateLog(root, (log) => {
      // One failure is the lesson's: the named command's, else the latest the regexes match.
      const latest = (es: [string, FailureEntry][]) => es.sort(([, a], [, b]) => (a.lastAt < b.lastAt ? 1 : -1))[0]?.[1];
      const all = Object.entries(log);
      const hit = latest(all.filter(([, e]) => e.command === wanted)) ?? latest(all.filter(([, e]) => regexes.some((re) => testCapped(re, e.command))));
      if (hit) hit.lessonId = lesson.id;
    });
  } catch {
    /* the rule is saved either way */
  }
}

const forget: Tool = {
  name: "forget",
  description: "Delete a remembered project rule, by id or by words from its text. With several matches, nothing is deleted and the matches are listed.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "The rule id, like r_ab12cd34." },
      query: { type: "string", description: "Words from the rule's text." },
    },
    additionalProperties: false,
  },
  handler(args, root) {
    const id = str(args.id, "id");
    const query = str(args.query, "query");
    if (!id && !query) throw new InputError("give an id or a query");
    if (id?.startsWith("md_")) {
      // A CLAUDE.md line is derived again on every hook: retire it (kept, hidden) instead of deleting it.
      const r = mutate(root, (rules) => {
        const md = rules.find((x) => x.id === id) ?? mdRules(root, rules).find((x) => x.id === id);
        if (!md) return { rules, value: undefined };
        return { rules: [...rules.filter((x) => x.id !== id), { ...md, status: "retired" as const }], value: md };
      }).value;
      if (!r) return text(`No rule matches ${id}.`, true);
      updateStats(root, (s) => void (s[id] && delete s[id].violations));
      return text(`retired [${id}] ${r.text}. It comes from CLAUDE.md, so it stays there: delete the line to remove it for good.`);
    }
    const res = mutate(root, (rules) => {
      let hits: Rule[];
      if (id) hits = rules.filter((r) => r.id === id);
      else {
        const q = words(query!);
        hits = rules.filter((r) => r.status === "active" && [...q].every((w) => words(`${r.text} ${r.why ?? ""}`).has(w)));
      }
      if (hits.length !== 1) return { rules, value: { hits } };
      return { rules: rules.filter((r) => r.id !== hits[0]!.id), value: { hits } };
    });
    const hits = res.value.hits;
    if (hits.length === 0) return text(`No rule matches ${id ?? JSON.stringify(query)}.`, true);
    if (hits.length > 1) return text(`Several rules match; nothing was deleted. Ask which one:\n${hits.map((r) => `- ${ruleLine(r)}`).join("\n")}`);
    return text(`forgot [${hits[0]!.id}] ${hits[0]!.text}`);
  },
};

const updateRule: Tool = {
  name: "update_rule",
  description:
    "Change a remembered rule in place: its text, reason, scope or expiry. Use it when the user corrects or adds to a rule (\"that applies to all of src/pages\", \"because the API is rate limited\"). To remove a scope field pass an empty list (paths: [], tools: [], commands: []); to remove the expiry pass expires: null. For a rule flagged stale: pass the new paths, or status \"active\" to keep it as it is. status \"retired\" says it no longer applies (kept for history; use forget to delete).",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string" },
      text: { type: "string" },
      why: { type: "string" },
      kind: { type: "string", enum: KINDS },
      backed_by: { type: "string", description: "A project file that now enforces this rule (after propose_check was applied), e.g. .githooks/pre-push. It must exist. It counts as evidence (and the rule stops being briefed) only once it is installed, still as propose_check generated it, and passes a test." },
      confirm: { type: "boolean", description: "true when the user agrees to keep a rule you learned (one on probation): it can then block." },
      merged: { type: "boolean", description: "true when the user says the until-merged branch was merged but git can't show it (branch gone or never traced): ends the rule. The user approves it." },
      status: { type: "string", enum: ["active", "retired"], description: "active = confirm or reactivate (a stale or expired rule applies again); retired = no longer applies." },
      anchors: { type: "array", items: { type: "string" }, description: "Replace the things whose disappearance makes the rule stale. An empty list removes them." },
      ...SCOPE_PROPS,
      paths: { ...SCOPE_PROPS.paths, description: `${SCOPE_PROPS.paths.description} An empty list removes the path scope.` },
      tools: { ...SCOPE_PROPS.tools, description: `${SCOPE_PROPS.tools.description} An empty list removes the tool scope.` },
      commands: { ...SCOPE_PROPS.commands, description: `${SCOPE_PROPS.commands.description} An empty list removes the command scope.` },
      expires: { ...SCOPE_PROPS.expires, type: ["object", "null"], description: `${SCOPE_PROPS.expires.description} null removes the expiry.` },
      enforce: { ...ENFORCE_PROP, type: ["object", "null"], description: `${ENFORCE_PROP.description} null turns enforcement off.` },
    },
    required: ["id"],
    additionalProperties: false,
  },
  handler(args, root) {
    const id = str(args.id, "id", true)!;
    const textIn = str(args.text, "text");
    const why = str(args.why, "why");
    // [] means "remove this scope field"; strList turns it into undefined, so ask separately.
    const clear = (v: unknown) => Array.isArray(v) && v.length === 0;
    const paths = cleanPaths(strList(args.paths, "paths"), root);
    const tools = strList(args.tools, "tools");
    const commands = checkRegexes(strList(args.commands, "commands"));
    const topics = strList(args.topics, "topics");
    const expires = parseExpiry(args.expires, root);
    const enf = parseEnforce(args.enforce, root);
    const status = args.status;
    const backedBy = str(args.backed_by, "backed_by") && cleanPaths([str(args.backed_by, "backed_by")!], root)![0]!;
    if (backedBy && !existsSync(join(root, backedBy))) throw new InputError(`${backedBy} does not exist yet: apply the proposed check first, then call update_rule again.`);
    if (status !== undefined && status !== "active" && status !== "retired") throw new InputError("status must be active or retired");
    const anchorsIn = cleanAnchors(strList(args.anchors, "anchors"), root);
    const wasStale = !!readLife(root).stale[id];
    // An ambiguous merge is ended only by merged: true (the user approves it); expires: null would make the freeze permanent.
    const cur = load(root).rules.find((x) => x.id === id);
    const ue = cur?.expires?.type === "until-merged" ? cur.expires : undefined;
    let confirmed = "";
    if (args.merged === true && Object.keys(args).some((k) => k !== "id" && k !== "merged" && args[k] !== undefined)) return text("merged: true takes no other change: confirm the merge first, then call update_rule again for anything else.", true);
    if (args.merged === true || ((args.expires === null || (args.expires as { type?: unknown } | undefined)?.type === "manual") && ue)) {
      const m = ue ? mergeState(root, ue) : undefined;
      const ambiguous = m?.state === "lost" || m?.state === "unresolved";
      if (args.merged === true) {
        if (!cur) return text(`No rule with id ${id}.`, true);
        if (!ue || cur.status !== "active") return text(`Rule ${id} is not an active until-merged rule: nothing to confirm.`, true);
        if (!ambiguous)
          return text(m!.state === "merged" ? `Git shows ${ue.branch} already merged into ${m!.def}: the rule ends by itself.` 
          : m!.state === undefined ? `Git can't tell about ${ue.branch} right now: try again.` : m!.state === "waiting" ? `Git has not seen ${ue.branch} yet: nothing to confirm.` : `Git shows ${ue.branch} still open: nothing to confirm.`, true);
        confirmed = ue.branch;
      } else if (ambiguous) return text(`Not changed: ${ue!.branch} is gone and git can't show it merged. Use merged: true if it was merged, or keep the rule.`, true);
    }
    // What was named and does not exist: reported, never recorded.
    const named = [...(anchorsIn ?? []), ...(paths ?? []).map(fixedPrefix).filter(Boolean)];
    const missing = named.filter((x) => !existingAnchors(root, [x]).length);
    // A new text that is mostly secret would make the store drop the whole rule: check first, change nothing.
    if (textIn) {
      const scrubbed = scrubDeep({ text: textIn }, contextFor(root)).text;
      if (scrubbed !== textIn && mostlySecret(scrubbed))
        return text("Nothing was changed: the new text looked like a secret, so the rule is kept as it was. Store where the secret lives instead.", true);
    }
    let blocked = false;
    let raced = false;
    let ended = "";
    let cleared = status === "active" || status === "retired";
    const res = mutate(root, (rules) => {
      let r = rules.find((x) => x.id === id);
      const md = !r && id.startsWith("md_") ? mdRules(root, rules).find((x) => x.id === id) : undefined;
      if (md) rules.push((r = { ...md })); // a CLAUDE.md line becomes a stored rule, same id (as when it escalates)
      if (!r) return { rules, value: null };
      if (status && r.status === "superseded") {
        blocked = true; // its replacement is the live rule
        return { rules, value: r.id };
      }
      if (status === "active" && r.status === "expired" && !expires && args.expires !== null) {
        ended = r.ended?.why ?? "its condition was met"; // it would be ended again by the next sweep
        return { rules, value: r.id };
      }
      // edited since the check above: change nothing (the edits below would be saved even with a "no change" value)
      if (confirmed && (r.expires?.type !== "until-merged" || r.expires.branch !== confirmed || r.status !== "active")) return (raced = true), { rules, value: r.id };
      const prevAnchors = r.anchors;
      if (args.confirm === true || status === "active") delete r.probation;
      if (backedBy) r.backedBy = backedBy;
      if (textIn) r.text = textIn;
      if (why) r.why = why;
      if (KINDS.includes(args.kind as Kind)) r.kind = args.kind as Kind;
      if (paths) r.scope.paths = paths;
      else if (clear(args.paths)) delete r.scope.paths;
      if (tools) r.scope.tools = tools;
      else if (clear(args.tools)) delete r.scope.tools;
      if (commands) r.scope.commands = commands;
      else if (clear(args.commands)) delete r.scope.commands;
      if (topics) r.scope.topics = topics.map((t) => t.toLowerCase());
      else if (textIn || paths || clear(args.paths)) r.scope.topics = deriveTopics(r.text, r.scope.paths);
      if (expires) r.expires = expires;
      else if (args.expires === null) delete r.expires;
      if (textIn && r.enforce?.derived && !enf?.match) {
        const m = matchOf({ ...r, enforce: undefined }); // a new text: read the form again (a positive wording has none)
        if (m) r.enforce.match = m;
        else (delete r.enforce.match, (r.enforce.mode = "remind"));
      }
      if (enf) {
        const match = enf.match ?? r.enforce?.match;
        const mode = enf.mode ?? r.enforce?.mode ?? "remind";
        const lowered = enf.mode ? enf.mode === "remind" : r.enforce?.lowered; // only an explicit remind from update_rule is a lowering
        r.enforce = { mode, ...(lowered ? { lowered } : {}), ...(match ? { match } : {}), ...(!enf.match && r.enforce?.derived ? { derived: true } : {}) };
        needMatch(r);
      } else if (args.enforce === null) delete r.enforce;
      // Anchors: as given, or re-derived from new paths (only what exists is recorded).
      const reanchor = anchorsIn !== undefined || clear(args.anchors) || paths !== undefined || clear(args.paths);
      if (anchorsIn) r.anchors = existingAnchors(root, anchorsIn);
      else if (clear(args.anchors)) delete r.anchors;
      else if (paths || clear(args.paths)) r.anchors = deriveAnchors(root, r.text, r.scope.paths, (r.anchors ?? []).filter((a) => a.includes("#")));
      if (r.anchors && !r.anchors.length) delete r.anchors;
      // Nothing new that exists: a stale rule keeps what it was waiting for, so the next sweep does not clear it by accident.
      if (wasStale && !r.anchors && prevAnchors && status !== "active" && !clear(args.anchors) && !clear(args.paths)) r.anchors = prevAnchors;
      if (confirmed) {
        r.status = "expired";
        r.ended = { at: new Date().toISOString(), why: `user confirmed ${confirmed} was merged (git could not tell)` };
        cleared = true;
      } else if (status === "retired") {
        r.status = "retired";
        r.ended = { at: new Date().toISOString(), why: "retired with update_rule" };
      } else if (status === "active") {
        r.status = "active"; // a confirmation: what is gone is no longer something the rule waits for
        delete r.ended;
        r.anchors = r.anchors?.filter((a) => anchorMissing(root, a) === false);
        if (!r.anchors?.length) delete r.anchors;
      } else if (wasStale && (clear(args.paths) || clear(args.anchors) || (reanchor && !!r.anchors?.length && r.anchors.every((a) => anchorMissing(root, a) === false)))) {
        cleared = true; // new paths that exist (or none wanted) clear the flag
      }
      return { rules, value: r.id };
    });
    if (raced) return text(`Rule ${id} was changed meanwhile: nothing was confirmed. Check it and ask again.`, true);
    if (!res.value) return text(`No rule with id ${id}.`, true);
    if (ended) return text(`Rule ${id} ended (${ended}); it would end again. To bring it back give a new expires (or expires null for none) with status active, or forget it.`, true);
    if (blocked) return text(`Rule ${id} was replaced by another; update that one.`, true);
    if (res.known[id]) return text(knownRefusal(res.known[id]!, "update_rule"), true);
    if (res.rejected.includes(id)) return text("Not stored: the new text looked like a secret, so the rule is kept as it was. Store where the secret lives instead.", true);
    if (confirmed) audit(root, { event: "merge-confirmed", id, branch: confirmed });
    if (cleared) unstale(root, id);
    if (args.confirm === true && cur?.probation) recordEvidence(root, "user", [{ rule: cur, kind: "confirmed" }], "update_rule confirm"); // the user's say-so (approval-gated), counted as such
    if (args.enforce !== undefined) resetViolations(root, id);
    const lines = [`updated ${ruleLine(res.rules.find((r) => r.id === id)!)}`];
    if (backedBy) {
      const back = res.rules.find((r) => r.id === id)!;
      verifyBacked(root, [back]);
      lines.push(`${backedNote(back, readStats(root)[id])}${readStats(root)[id]?.check?.proven ? "" : ". Until the check is installed and tested, the rule is still briefed and enforced by the plugin."}`);
    }
    if (missing.length) lines.push(`Not found, so not recorded: ${missing.join(", ")}.`);
    if (wasStale && !cleared) lines.push("Still flagged stale: none of the new paths exist. Give paths that exist, or status active to keep the rule as it is.");
    const clash = textIn ? conflictsSection(root, id, textIn, res.rules.find((r) => r.id === id)?.why, res.rules.filter((r) => r.id !== id)) : "";
    if (clash) lines.push(clash);
    if (textIn || paths || tools || commands || enf || clear(args.commands)) lines.push(...dryRun(root, res.rules.find((r) => r.id === id)!));
    return text(lines.join("\n"));
  },
};

const kchars = (n: number) => `${(n / 1000).toFixed(1)}K`;
const day = (iso?: string) => (iso ? iso.slice(0, 10) : "not yet");

/** Rules that keep being broken or already block, and for which a ready-made check exists. */
function checkable(root: string, stored: Rule[]): string[] {
  const stats = readStats(root);
  return [...stored.filter((r) => r.status === "active"), ...mdRules(root, stored)]
    .filter((r) => !r.backedBy && (violationCount(stats[r.id]) >= 2 || r.enforce?.mode === "block") && usable(proposals(root, r)).length)
    .map((r) => r.id);
}

/** One line per rule that has a record: shown, saves, breaks, mode, last shown; worst first; with the next step where there is one. */
export function scorecard(root: string, stored: Rule[]): string {
  verifyBacked(root, stored);
  const stats = readStats(root);
  const md = mdRules(root, stored); // CLAUDE.md rules are watched from the start, so they score from the start
  const rows = [...stored.filter((r) => r.status === "active"), ...md].map((r) => ({ r, x: stats[r.id], breaks: violationCount(stats[r.id]), kept: (stats[r.id]?.alternative ?? 0) + (stats[r.id]?.confirmed ?? 0), any: ["reminded", "denied", "alternative", "confirmed"].reduce((n, k) => n + ((stats[r.id] as Record<string, number> | undefined)?.[k] ?? 0), 0), shown: stats[r.id]?.surfaced ?? 0 }));
  if (!rows.length) return "No rules to score yet.";
  rows.sort((a, b) => b.breaks - a.breaks || a.kept - b.kept || b.shown - a.shown);
  const lines = rows.map(({ r, x, breaks, any, shown }) => {
    const age = Math.floor((Date.now() - Date.parse(r.when)) / 86_400_000);
    const hint =
      breaks >= 2 && !r.backedBy && usable(proposals(root, r)).length ? ` → check it? broken ${breaks}×: propose_check rule_id ${r.id}`
      : shown >= 10 && !any && !breaks && matchOf(r) ? ` → retire? shown ${shown}×, no sign it helped, never broken: /forget ${r.id}`
      : !shown && !breaks && age >= RETIRE_AFTER_DAYS && (r.scope.paths?.length || r.scope.commands?.length) ? ` → retire? never shown in ${age} days: /forget ${r.id}`
      : r.probation ? ` → confirm? learned, not confirmed: update_rule id ${r.id} confirm true`
      : "";
    const from = r.id.startsWith("md_") ? /written in (\S+:\d+)/.exec(r.why ?? "")?.[1] : undefined;
    return `${r.id}  shown ${shown} · reminded ${x?.reminded ?? 0} · denied ${x?.denied ?? 0} · alternative ${x?.alternative ?? 0} · confirmed ${x?.confirmed ?? 0} · broken ${breaks} · ${r.enforce?.mode === "block" ? "block" : "remind"} · last ${day(x?.lastSurfaced)}  ${r.text}${from ? ` (${from})` : ""}${r.backedBy ? ` ${backedNote(r, x)}` : ""}${hint}`;
  });
  const sum = (f: (v: (typeof rows)[number]) => number) => rows.reduce((n, v) => n + f(v), 0);
  const blocking = rows.filter((v) => v.r.enforce?.mode === "block").length;
  lines.push(`Totals: ${sum((v) => v.shown)} shown, ${sum((v) => v.x?.reminded ?? 0)} reminded, ${sum((v) => v.x?.denied ?? 0)} denied, ${sum((v) => v.x?.alternative ?? 0)} alternative, ${sum((v) => v.x?.confirmed ?? 0)} confirmed, ${sum((v) => v.breaks)} breaks, ${blocking} blocking`);
  const inj = injectedStats(root);
  if (inj) lines.push(`Context used: this session ~${kchars(inj.latest.chars)} (${inj.latest.events} message${inj.latest.events === 1 ? "" : "s"} added) · avg ~${kchars(inj.avg)}/session (cap ${kchars(MAX_SESSION_CHARS)})`);
  return lines.join("\n");
}

/** A stored command pattern outside the safe subset is switched off (S20): say so, with the reason. */
const unsafeNote = (r: Rule) => {
  const bad = [...(r.scope.commands ?? []), ...(r.enforce?.match?.commands ?? [])].map(patternProblem).find(Boolean);
  return bad ? `⛔ command pattern disabled (${bad}): fix it with update_rule` : "";
};

const listRules: Tool = {
  name: "list_rules",
  description: "List this project's remembered rules (decisions, constraints, lessons, preferences), with who said them, when and why.",
  inputSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["active", "all"], description: "active (default) or all, including expired, stale and superseded" },
      path: { type: "string", description: "Only rules that apply to this project-relative path (plus project-wide ones)" },
      query: { type: "string", description: "Only rules containing these words" },
      view: { type: "string", enum: ["list", "score"], description: "score: a scorecard per rule (shown, reminded, denied, alternative, confirmed, broken; rule kept means only alternative and confirmed), worst first, with what to do about each. Print it as is." },
    },
    additionalProperties: false,
  },
  handler(args, root) {
    const store = load(root);
    if (store.readOnly) return text(`Project memory is paused: ${store.readOnly}.`, true);
    if (args.view === "score") return text(scorecard(root, store.rules));
    const all = args.status === "all";
    let rules = [...store.rules.filter((r) => all || r.status === "active"), ...mdRules(root, store.rules)];
    const path = str(args.path, "path");
    if (path) {
      const rel = relativeTo(root, path) ?? normPath(path); // an absolute path inside the project becomes relative
      rules = rules.filter((r) => !r.scope.paths?.length || matchesAny(rel, r.scope.paths));
    }
    const query = str(args.query, "query");
    if (query) {
      const q = words(query);
      rules = rules.filter((r) => {
        const w = words(`${r.text} ${r.why ?? ""} ${(r.scope.topics ?? []).join(" ")}`);
        return [...q].every((x) => w.has(x));
      });
    }
    if (rules.length === 0) return text(store.rules.length || path || query ? "No matching rules." : "No rules remembered for this project yet.");
    verifyBacked(root, rules);
    const stats = readStats(root);
    const lines = rules.map((r) => {
      const n = violationCount(stats[r.id]);
      const meta = [r.backedBy ? backedNote(r, stats[r.id]) : "", r.probation ? "🌱 learned, unconfirmed" : "", r.enforce?.mode === "block" ? "⛔ block" : "", notEnforceable(r.enforce?.match?.tools).length ? `not enforceable: ${notEnforceable(r.enforce?.match?.tools).join(", ")}` : "", n ? `⚠ broken ${n}×` : "", unsafeNote(r), `${r.who}, ${r.when.slice(0, 10)}`, describeScope(r), describeExpiry(r), all && r.status !== "active" ? r.status : "", r.ended?.why ?? ""].filter(Boolean);
      return `- [${r.id}] ${r.text}${r.why ? ` (why: ${r.why})` : ""} — ${meta.join(" · ")}`;
    });
    return text(lines.join("\n"));
  },
};

const checkRules: Tool = {
  name: "check_rules",
  description: "Re-check now whether rules have expired (a branch was merged, a file is gone, a date passed) or gone stale (a file or folder they point at no longer exists). Use it after a merge or a big move of files in the middle of a session.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler(_args, root) {
    const { changes, checked, notes } = sweep(root);
    const lines = changes.map((c) => `- [${c.id}] ${c.text}: ${c.from} -> ${c.to} (${c.why})`);
    const stale = load(root).rules.filter((r) => r.status === "stale").map((r) => ({ id: r.id, text: r.text, why: r.ended?.why ?? "something it points at is gone" }));
    const out = [changes.length ? `Checked ${checked} rules, changed:\n${lines.join("\n")}` : `Checked ${checked} rules: nothing changed.`, ...notes, staleBlock(stale)].filter(Boolean);
    if (changes.length) out.push("Tell the user in one short line what changed.");
    return text(out.join("\n"));
  },
};

const curate: Tool = {
  name: "curate",
  description: "Check the project's CLAUDE.md files and memory for duplicate lines, contradictions, stale paths, lines that belong in scoped memory, temporary lines and rules that never come up. Returns numbered, exact proposed edits. Apply them one at a time so the user accepts each.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler(_args, root) {
    const report = curateReport(root);
    const ids = checkable(root, load(root).rules);
    return text(ids.length ? `${report}\nRules a check could enforce outside Claude (offer each one; the user decides): ${ids.join(", ")}. propose_check rule_id <id>.` : report);
  },
};

const allowOnce: Tool = {
  name: "allow_once",
  description: "Let ONE action through that a blocking rule refused. Call it only after the user explicitly agreed, in this conversation, to do that action anyway. The user approves it in a prompt that shows the exact action; the pass covers only that action (the one just blocked), once, within 5 minutes. Run the blocked action first, so there is something to allow.",
  inputSchema: {
    type: "object",
    properties: {
      rule_id: { type: "string", description: "The id of the rule that blocked the action, as given in the refusal." },
      reason: { type: "string", description: "Why the user wants it, in their words." },
    },
    required: ["rule_id", "reason"],
    additionalProperties: false,
  },
  handler(args, root) {
    const id = str(args.rule_id, "rule_id", true)!;
    const reason = str(args.reason, "reason", true)!;
    const r = load(root).rules.find((x) => x.id === id);
    if (!r) return text(`No rule with id ${id}.`, true);
    if (r.enforce?.mode !== "block" || !isLive(r)) return text(`[${id}] is not blocking anything: no pass needed.`);
    return text(`One pass for [${id}] ${r.text}: the blocked action goes through once, within 5 minutes. Run it now, unchanged.`);
  },
};

const proposeCheck: Tool = {
  name: "propose_check",
  description: "Propose a check that enforces a rule outside Claude (a package.json preinstall script, a git pre-push hook, a .gitignore entry), so people and CI keep it too. Returns exact edits: apply each with your own Edit or Write (the user approves), then call update_rule with backed_by. Offer it when a rule keeps being broken or has just started blocking.",
  inputSchema: { type: "object", properties: { rule_id: { type: "string", description: "The rule's id." } }, required: ["rule_id"], additionalProperties: false },
  handler(args, root) {
    const id = str(args.rule_id, "rule_id", true)!;
    const store = load(root);
    const r = [...store.rules, ...mdRules(root, store.rules)].find((x) => x.id === id);
    if (!r) return text(`No rule with id ${id}.`, true);
    const ps = proposals(root, r);
    if (!ps.length) return text(`No ready-made check fits [${id}]. Supported: use one package manager (not another), no push to main, no force push, keep .env out of git.`);
    const lines = [`Checks for [${id}] ${r.text.replace(/[.!]+$/, "")}. Paths are relative to the project root. Apply one at a time with your own Edit/Write; the user approves each:`];
    ps.forEach((p, i) => {
      lines.push(`${i + 1}. ${p.kind === "manual" ? p.explain : `${p.kind} ${p.file}: ${p.explain}`}`);
      if (p.kind !== "manual") lines.push(JSON.stringify({ file: p.file, ...(p.content !== undefined ? { content: p.content } : { old_string: p.old_string, new_string: p.new_string }) }));
      if (p.run) lines.push(`   Then ask the user to run (do not run it yourself): ${p.run}`);
    });
    const files = usable(ps).map((p) => p.file);
    const first = usable(ps)[0];
    if (first?.proof !== undefined) updateStats(root, (st) => void ((st[id] ??= { surfaced: 0 }).check = { file: first.file, hash: sha(first.proof!) })); // what a later verification compares the installed check with
    if (files.length) lines.push(`After it is applied: update_rule id ${id} backed_by "${files[0]}". Then tell the user in one line what the check does.`);
    return text(lines.join("\n"));
  },
};

export const TOOLS: Tool[] = [remember, updateRule, forget, listRules, checkRules, curate, allowOnce, proposeCheck];

/** Run a tool, turning input mistakes into a readable error result. */
export function runTool(tool: Tool, args: Record<string, unknown>, root: string): ToolResult {
  try {
    return tool.handler(args, root);
  } catch (e) {
    if (e instanceof InputError) return text(`${tool.name}: ${e.message}`, true);
    throw e;
  }
}
