// MCP tools: the structured way to write and read project memory. Each returns short plain text.
import { load, mutate, newId } from "../store/store.ts";
import type { Expiry, Kind, Rule, Scope, Who } from "../store/schema.ts";
import { matchesAny, normPath } from "../recall/glob.ts";
import { deriveTopics, words } from "../recall/topics.ts";
import { MARK } from "../secrets/scrub.ts";
import { describeExpiry, describeScope } from "../recall/format.ts";

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, root: string) => ToolResult;
};

export const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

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

function cleanPaths(paths: string[] | undefined, root: string): string[] | undefined {
  return paths?.map((p) => {
    let rel = p.replace(/\\/g, "/");
    const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
    if (rel.startsWith(r + "/")) rel = rel.slice(r.length + 1);
    else if (rel.startsWith("/") && !rel.startsWith(r)) throw new InputError(`path ${p} is outside this project`);
    if (rel.split("/").includes("..")) throw new InputError(`path ${p} must stay inside the project`);
    return normPath(rel);
  });
}

function checkRegexes(list: string[] | undefined): string[] | undefined {
  for (const c of list ?? []) {
    try {
      new RegExp(c);
    } catch (e) {
      throw new InputError(`command pattern ${JSON.stringify(c)} is not a valid regular expression: ${(e as Error).message}`);
    }
  }
  return list;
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
    case "until-merged":
      return { type: "until-merged", branch: str(e.branch, "expires.branch", true)! };
    case "until-file-gone":
      return { type: "until-file-gone", path: cleanPaths([str(e.path, "expires.path", true)!], root)![0]! };
    case "manual":
      return { type: "manual" };
    default:
      throw new InputError("expires.type must be date, until-merged, until-file-gone or manual");
  }
}

const KINDS: Kind[] = ["decision", "constraint", "preference", "lesson"];
const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").replace(/[.!\s]+$/, "").trim();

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
    "Save a lasting project rule, decision, preference or lesson so later sessions know it. Call this when the user states something that should hold beyond the current task (\"from now on…\", \"never…\", \"don't touch X until Y\", \"we use pnpm because…\") or explains why something must be done a certain way. Do NOT call it for one-off instructions about the current task. Write text as a short imperative instruction. Use the narrowest scope that fits: paths for a folder or file, commands for a shell command. Put any 'until …' condition into expires. Include the reason in why when the user gave one or it is clear from the conversation. Never include secrets: say where a secret lives instead (e.g. 'the key is in .env as STRIPE_KEY').",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "The rule as a short instruction, one or two sentences." },
      why: { type: "string", description: "The reason behind it, in the user's words if they gave one." },
      source: { type: "string", enum: ["user", "claude"], description: "user = the user said it (default); claude = you inferred it." },
      kind: { type: "string", enum: KINDS },
      ...SCOPE_PROPS,
      replaces: { type: "array", items: { type: "string" }, description: "Ids of older rules this one replaces." },
    },
    required: ["text"],
    additionalProperties: false,
  },
  handler(args, root) {
    const textIn = str(args.text, "text", true)!;
    const why = str(args.why, "why");
    const who: Who = args.source === "claude" ? "claude" : "user";
    const kind: Kind = KINDS.includes(args.kind as Kind) ? (args.kind as Kind) : "decision";
    const paths = cleanPaths(strList(args.paths, "paths"), root);
    const tools = strList(args.tools, "tools");
    const commands = checkRegexes(strList(args.commands, "commands"));
    const scope: Scope = { ...(paths ? { paths } : {}), ...(tools ? { tools } : {}), ...(commands ? { commands } : {}) };
    const topics = strList(args.topics, "topics")?.map((t) => t.toLowerCase()) ?? deriveTopics(textIn, paths);
    if (topics.length) scope.topics = topics;
    const expires = parseExpiry(args.expires, root);
    const replaces = strList(args.replaces, "replaces") ?? [];

    const res = mutate(root, (rules) => {
      const now = new Date().toISOString();
      const same = rules.find((r) => r.status === "active" && norm(r.text) === norm(textIn));
      if (same) {
        if (why) same.why = why;
        same.scope = scope;
        if (expires) same.expires = expires;
        return { rules, value: { id: same.id, updated: true } };
      }
      const id = newId();
      for (const r of rules) {
        if (replaces.includes(r.id) && r.status === "active") {
          r.status = "superseded";
          r.supersededBy = id;
        }
      }
      const rule: Rule = {
        id,
        text: textIn,
        ...(why ? { why } : {}),
        who,
        when: now,
        kind,
        scope,
        ...(expires ? { expires } : {}),
        status: "active",
        ...(replaces.length ? { supersedes: replaces } : {}),
      };
      return { rules: [...rules, rule], value: { id, updated: false } };
    });
    if (res.rejected.includes(res.value.id))
      return text(
        "Not stored: it looked like a secret. Project memory never keeps secrets. Store where to find it instead, e.g. 'the API key is in .env as STRIPE_KEY'.",
        true,
      );
    const saved = res.rules.find((r) => r.id === res.value.id)!;
    const lines = [`${res.value.updated ? "already remembered, updated" : "remembered"} ${ruleLine(saved)}`];
    if (saved.text.includes(MARK)) lines.push("Part of it looked like a secret and was removed before saving.");
    if (!saved.why) lines.push(`No reason recorded. If the user gives one, call update_rule with id ${saved.id} and why.`);
    if (replaces.length) lines.push(`Replaced: ${replaces.join(", ")}.`);
    lines.push("Tell the user in one short line what you remembered.");
    return text(lines.join("\n"));
  },
};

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
    "Change a remembered rule in place: its text, reason, scope or expiry. Use it when the user corrects or adds to a rule (\"that applies to all of src/pages\", \"because the API is rate limited\").",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string" },
      text: { type: "string" },
      why: { type: "string" },
      kind: { type: "string", enum: KINDS },
      ...SCOPE_PROPS,
    },
    required: ["id"],
    additionalProperties: false,
  },
  handler(args, root) {
    const id = str(args.id, "id", true)!;
    const textIn = str(args.text, "text");
    const why = str(args.why, "why");
    const paths = cleanPaths(strList(args.paths, "paths"), root);
    const tools = strList(args.tools, "tools");
    const commands = checkRegexes(strList(args.commands, "commands"));
    const topics = strList(args.topics, "topics");
    const expires = parseExpiry(args.expires, root);
    const res = mutate(root, (rules) => {
      const r = rules.find((x) => x.id === id);
      if (!r) return { rules, value: null };
      if (textIn) r.text = textIn;
      if (why) r.why = why;
      if (KINDS.includes(args.kind as Kind)) r.kind = args.kind as Kind;
      if (paths) r.scope.paths = paths;
      if (tools) r.scope.tools = tools;
      if (commands) r.scope.commands = commands;
      if (topics) r.scope.topics = topics.map((t) => t.toLowerCase());
      else if (textIn || paths) r.scope.topics = deriveTopics(r.text, r.scope.paths);
      if (expires) r.expires = expires;
      return { rules, value: r.id };
    });
    if (!res.value) return text(`No rule with id ${id}.`, true);
    if (res.rejected.includes(id)) return text("Not stored: the new text looked like a secret, so the rule was removed. Store where the secret lives instead.", true);
    return text(`updated ${ruleLine(res.rules.find((r) => r.id === id)!)}`);
  },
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
    },
    additionalProperties: false,
  },
  handler(args, root) {
    const store = load(root);
    if (store.readOnly) return text(`Project memory is paused: ${store.readOnly}.`, true);
    const all = args.status === "all";
    let rules = store.rules.filter((r) => all || r.status === "active");
    const path = str(args.path, "path");
    if (path) rules = rules.filter((r) => !r.scope.paths?.length || matchesAny(normPath(path), r.scope.paths));
    const query = str(args.query, "query");
    if (query) {
      const q = words(query);
      rules = rules.filter((r) => {
        const w = words(`${r.text} ${r.why ?? ""} ${(r.scope.topics ?? []).join(" ")}`);
        return [...q].every((x) => w.has(x));
      });
    }
    if (rules.length === 0) return text(store.rules.length ? "No matching rules." : "No rules remembered for this project yet.");
    const lines = rules.map((r) => {
      const meta = [`${r.who}, ${r.when.slice(0, 10)}`, describeScope(r), describeExpiry(r), all && r.status !== "active" ? r.status : ""].filter(Boolean);
      return `- [${r.id}] ${r.text}${r.why ? ` (why: ${r.why})` : ""} — ${meta.join(" · ")}`;
    });
    return text(lines.join("\n"));
  },
};

export const TOOLS: Tool[] = [remember, updateRule, forget, listRules];

/** Run a tool, turning input mistakes into a readable error result. */
export function runTool(tool: Tool, args: Record<string, unknown>, root: string): ToolResult {
  try {
    return tool.handler(args, root);
  } catch (e) {
    if (e instanceof InputError) return text(`${tool.name}: ${e.message}`, true);
    throw e;
  }
}
