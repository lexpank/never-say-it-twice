// src/util/log.ts
import { appendFileSync, mkdirSync as mkdirSync2 } from "node:fs";

// src/secrets/scrub.ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
var MARK = "[secret removed]";
var SHAPES = [
  { kind: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { kind: "anthropic/openai key", re: /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "github token", re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{30,}\b/g },
  { kind: "github token", re: /\bgithub_pat_[A-Za-z0-9_]{30,}/g },
  { kind: "npm token", re: /\bnpm_[A-Za-z0-9]{30,}\b/g },
  { kind: "aws key id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "stripe key", re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: "google api key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  // URL with a user and password before the host: keep the scheme and host, drop the credentials
  { kind: "url credentials", re: /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi },
  { kind: "bearer token", re: /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  { kind: "basic auth", re: /\b[Bb]asic\s+[A-Za-z0-9+/]{16,}={0,2}/g }
];
var SECRET_NAME = "(?:[A-Za-z0-9_.-]*?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|credentials?))";
var ASSIGNMENT = new RegExp(
  `(${SECRET_NAME}["']?\\s*(?::|=|=>)\\s*)(?:"([^"\\n]{4,})"|'([^'\\n]{4,})'|([^\\s"',;}{)\\]<]{4,}))`,
  "gi"
);
var HARMLESS_VALUE = /^(?:true|false|null|none|undefined|required|optional|string|number|boolean|<[^>]*>|\$\{?[A-Z_][A-Z0-9_]*\}?|process\.env\.[A-Z_][A-Z0-9_]*|os\.environ.*|env\(.*|\[secret removed\]|\*+|x+|\.\.\.)$/i;
var LONG_RUN = /[A-Za-z0-9+/_=-]{32,}/g;
function entropy(s) {
  const counts = /* @__PURE__ */ new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}
function looksLikeSecretRun(run) {
  if (/^[0-9a-f]{40}$/i.test(run) || /^[0-9a-f]{64}$/i.test(run)) return false;
  if (/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(run)) return false;
  if (/^[A-Za-z]+(?:[-_][A-Za-z]+)+$/.test(run)) return false;
  if (/^[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*$/.test(run) && !/[0-9]/.test(run)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(run)).length;
  if (classes < 2) return false;
  return entropy(run) > 4;
}
var HARMLESS_ENV = /^(?:true|false|yes|no|on|off|null|none|development|production|staging|test|debug|info|warn|error|localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;
function readEnvValues(projectRoot2) {
  if (!projectRoot2) return [];
  let names;
  try {
    names = readdirSync(projectRoot2);
  } catch {
    return [];
  }
  const values = /* @__PURE__ */ new Set();
  for (const name of names) {
    if (!/^\.env(?:\..+)?$/.test(name) || /\.(?:example|sample|template|dist)$/.test(name)) continue;
    let body;
    try {
      body = readFileSync(join(projectRoot2, name), "utf8");
    } catch {
      continue;
    }
    for (const line of body.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      let v = (m[1] ?? "").trim();
      if (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, "");
      if (v.length < 8 || HARMLESS_ENV.test(v) || /^\d+$/.test(v) || /^\.?\.?\/[\w./-]*$/.test(v)) continue;
      values.add(v);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}
var cache = /* @__PURE__ */ new Map();
function contextFor(projectRoot2) {
  const key = projectRoot2 ?? "";
  let ctx = cache.get(key);
  if (!ctx) {
    ctx = { envValues: readEnvValues(projectRoot2) };
    cache.set(key, ctx);
  }
  return ctx;
}
function scrub(input, ctx = { envValues: [] }) {
  const redactions = [];
  let text2 = input;
  for (const v of ctx.envValues) {
    if (text2.includes(v)) {
      text2 = text2.split(v).join(MARK);
      redactions.push({ kind: "project env value" });
    }
  }
  for (const d of SHAPES) {
    text2 = text2.replace(d.re, (match, scheme) => {
      redactions.push({ kind: d.kind });
      if (d.kind === "url credentials" && typeof scheme === "string") return `${scheme}${MARK}@`;
      return MARK;
    });
  }
  text2 = text2.replace(ASSIGNMENT, (whole, prefix, dq, sq, bare) => {
    const value = dq ?? sq ?? bare ?? "";
    if (HARMLESS_VALUE.test(value) || value.includes(MARK)) return whole;
    redactions.push({ kind: "secret assignment" });
    const quote = dq !== void 0 ? '"' : sq !== void 0 ? "'" : "";
    return `${prefix}${quote}${MARK}${quote}`;
  });
  text2 = text2.replace(LONG_RUN, (run) => {
    if (!looksLikeSecretRun(run)) return run;
    redactions.push({ kind: "high-entropy string" });
    return MARK;
  });
  return { text: text2, redactions };
}
function scrubDeep(value, ctx, out = []) {
  if (typeof value === "string") {
    const r = scrub(value, ctx);
    out.push(...r.redactions);
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, ctx, out));
  if (value && typeof value === "object") {
    const res = {};
    for (const [k, v] of Object.entries(value)) res[k] = scrubDeep(v, ctx, out);
    return res;
  }
  return value;
}

// src/store/store.ts
import { existsSync as existsSync2, fsyncSync, closeSync, mkdirSync, openSync, readFileSync as readFileSync2, renameSync, writeFileSync, writeSync } from "node:fs";

// src/store/paths.ts
import { existsSync } from "node:fs";
import { dirname, join as join2, resolve } from "node:path";
function projectRoot(cwd) {
  const fromEnv = process.env.CLAUDE_PROJECT_DIR;
  if (fromEnv) return resolve(fromEnv);
  const start = resolve(cwd ?? process.cwd());
  let dir = start;
  for (; ; ) {
    if (existsSync(join2(dir, ".git"))) return dir;
    const up = dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}
function memoryPaths(root) {
  const dir = join2(root, ".claude", "memory");
  return {
    root,
    dir,
    rules: join2(dir, "rules.json"),
    lock: join2(dir, "rules.json.lock"),
    log: join2(dir, "log.jsonl"),
    state: join2(dir, "state"),
    gitignore: join2(dir, ".gitignore")
  };
}
var MEMORY_GITIGNORE = "# never-say-it-twice: rules.json is shared; these are per-machine\nlog.jsonl\nstate/\n*.lock\n*.tmp\n";

// src/store/schema.ts
var STORE_VERSION = 1;
var WHO = ["user", "claude", "failure"];
var KIND = ["decision", "constraint", "lesson", "preference"];
var STATUS = ["active", "expired", "stale", "superseded", "retired"];
var EXPIRY = ["date", "until-merged", "until-file-gone", "manual"];
var isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var isStr = (v) => typeof v === "string";
var isStrArr = (v) => Array.isArray(v) && v.every(isStr);
var optStrArr = (v) => v === void 0 || isStrArr(v);
function ruleProblem(r) {
  if (!isObj(r)) return "not an object";
  if (!isStr(r.id) || !r.id) return "missing id";
  if (!isStr(r.text) || !r.text.trim()) return "missing text";
  if (r.why !== void 0 && !isStr(r.why)) return "why is not text";
  if (!isStr(r.who) || !WHO.includes(r.who)) return "bad who";
  if (!isStr(r.when) || Number.isNaN(Date.parse(r.when))) return "bad when";
  if (!isStr(r.kind) || !KIND.includes(r.kind)) return "bad kind";
  if (!isStr(r.status) || !STATUS.includes(r.status)) return "bad status";
  if (!isObj(r.scope)) return "missing scope";
  const s = r.scope;
  if (!optStrArr(s.paths) || !optStrArr(s.tools) || !optStrArr(s.commands) || !optStrArr(s.topics)) return "bad scope";
  if (r.expires !== void 0 && (!isObj(r.expires) || !isStr(r.expires.type) || !EXPIRY.includes(r.expires.type)))
    return "bad expires";
  if (!optStrArr(r.anchors) || !optStrArr(r.supersedes)) return "bad anchors/supersedes";
  if (r.enforce !== void 0) {
    const e = r.enforce;
    if (!isObj(e) || !isObj(e.match) || e.mode !== "remind" && e.mode !== "block" || typeof e.violations !== "number")
      return "bad enforce";
  }
  if (!isObj(r.stats) || typeof r.stats.surfaced !== "number") return "bad stats";
  return null;
}
function normalize(r) {
  if (!isObj(r)) return r;
  return {
    who: "user",
    kind: "decision",
    status: "active",
    scope: {},
    ...r,
    stats: isObj(r.stats) ? r.stats : { surfaced: 0 }
  };
}

// src/store/store.ts
function readStore(paths) {
  if (!existsSync2(paths.rules)) return { rules: [], invalid: [], readOnly: false };
  let raw;
  try {
    raw = JSON.parse(readFileSync2(paths.rules, "utf8"));
  } catch {
    return { rules: [], invalid: [], readOnly: true };
  }
  const file = raw;
  if (typeof file.version === "number" && file.version > STORE_VERSION) return { rules: [], invalid: [], readOnly: true };
  const rules = [];
  const invalid = [];
  for (const rec of Array.isArray(file.rules) ? file.rules : []) {
    const r = normalize(rec);
    const problem = ruleProblem(r);
    if (problem) invalid.push({ record: rec, problem });
    else rules.push(r);
  }
  return { rules, invalid, readOnly: false };
}
function load(root) {
  return readStore(memoryPaths(root));
}
function ensureMemoryDir(paths) {
  mkdirSync(paths.dir, { recursive: true });
  if (!existsSync2(paths.gitignore)) writeFileSync(paths.gitignore, MEMORY_GITIGNORE);
}

// src/util/log.ts
function audit(root, entry) {
  try {
    const p = memoryPaths(root);
    ensureMemoryDir(p);
    mkdirSync2(p.dir, { recursive: true });
    const clean = scrubDeep({ at: (/* @__PURE__ */ new Date()).toISOString(), ...entry }, contextFor(root));
    appendFileSync(p.log, JSON.stringify(clean) + "\n");
  } catch {
  }
}

// src/hooks/io.ts
var CONTEXT_CAP = 4e3;
function context(event, text2) {
  const t = text2.length > CONTEXT_CAP ? text2.slice(0, CONTEXT_CAP - 20) + "\n\u2026(more omitted)" : text2;
  return { hookSpecificOutput: { hookEventName: event, additionalContext: t } };
}
async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}
async function handle(raw, handler) {
  let payload;
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return "";
  }
  const root = projectRoot(payload.cwd);
  try {
    const out = await handler(payload, root);
    return out ? JSON.stringify(out) : "";
  } catch (e) {
    audit(root, { event: "hook-error", hook: payload.hook_event_name, error: String(e?.message ?? e).slice(0, 300) });
    return "";
  }
}
async function runHook(handler, budgetMs = 1500) {
  const timer = setTimeout(() => process.exit(0), budgetMs);
  timer.unref();
  try {
    const out = await handle(await readStdin(), handler);
    if (out) process.stdout.write(out + "\n");
  } catch {
  }
  process.exit(0);
}

// src/hooks/session-start.ts
var sessionStart = (_payload, root) => {
  const active = load(root).rules.filter((r) => r.status === "active");
  if (active.length === 0) return;
  return context(
    "SessionStart",
    `never-say-it-twice: ${active.length} project rule${active.length === 1 ? "" : "s"} active; relevant ones are shown when they apply. Use the memory tools to remember, list or forget.`
  );
};

// src/mcp/server.ts
import { createInterface } from "node:readline";

// src/mcp/tools.ts
var text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...isError ? { isError } : {} });
function describeScope(r) {
  const s = r.scope;
  const parts = [];
  if (s.paths?.length) parts.push(`paths ${s.paths.join(", ")}`);
  if (s.tools?.length) parts.push(`tools ${s.tools.join(", ")}`);
  if (s.commands?.length) parts.push(`commands /${s.commands.join("/, /")}/`);
  if (s.topics?.length) parts.push(`topics ${s.topics.join(", ")}`);
  return parts.length ? parts.join("; ") : "whole project";
}
var listRules = {
  name: "list_rules",
  description: "List this project's remembered rules (decisions, constraints, lessons). Optionally only those that apply to a path.",
  inputSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["active", "all"], description: "active (default) or all, including expired/stale/superseded" },
      path: { type: "string", description: "Only rules whose path scope covers this project-relative path" }
    },
    additionalProperties: false
  },
  handler(args, root) {
    const all = args.status === "all";
    let rules = load(root).rules.filter((r) => all || r.status === "active");
    const path = typeof args.path === "string" ? args.path.replace(/^\.\//, "") : void 0;
    if (path) rules = rules.filter((r) => !r.scope.paths?.length || r.scope.paths.some((g) => path.startsWith(g.replace(/\*.*$/, ""))));
    if (rules.length === 0) return text(all ? "No rules remembered for this project yet." : "No active rules.");
    const lines = rules.map((r) => {
      const meta = [`${r.who}, ${r.when.slice(0, 10)}`, describeScope(r), all && r.status !== "active" ? r.status : ""].filter(Boolean);
      return `- [${r.id}] ${r.text}${r.why ? ` (why: ${r.why})` : ""} \u2014 ${meta.join(" \xB7 ")}`;
    });
    return text(lines.join("\n"));
  }
};
var TOOLS = [listRules];

// src/mcp/server.ts
var PROTOCOL = "2025-06-18";
var SERVER_INFO = { name: "never-say-it-twice", version: "0.1.0" };
function dispatch(req, root, tools = TOOLS) {
  const id = req.id ?? null;
  const isNotification = req.id === void 0;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  switch (req.method) {
    case "initialize": {
      const asked = typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : PROTOCOL;
      return ok({ protocolVersion: asked, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const name = req.params?.name;
      const tool = tools.find((t) => t.name === name);
      if (!tool) return fail(-32602, `unknown tool: ${String(name)}`);
      const args = req.params?.arguments ?? {};
      try {
        return ok(tool.handler(args, root));
      } catch (e) {
        const msg = String(e?.message ?? e).slice(0, 300);
        audit(root, { event: "tool-error", tool: tool.name, error: msg });
        return ok(text(`${tool.name} failed: ${msg}`, true));
      }
    }
    default:
      return isNotification ? null : fail(-32601, `method not found: ${req.method}`);
  }
}
function serve() {
  const root = projectRoot();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let res;
    try {
      res = dispatch(JSON.parse(line), root);
    } catch {
      res = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
    }
    if (res) process.stdout.write(JSON.stringify(res) + "\n");
  });
  rl.on("close", () => process.exit(0));
}

// src/cli.ts
var HOOKS = {
  "session-start": sessionStart
};
var [cmd, arg] = process.argv.slice(2);
if (cmd === "mcp") {
  serve();
} else if (cmd === "hook" && arg && HOOKS[arg]) {
  void runHook(HOOKS[arg]);
} else {
  process.exit(0);
}
