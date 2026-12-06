// src/util/log.ts
import { appendFileSync, existsSync as existsSync2 } from "node:fs";

// src/secrets/scrub.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
var MARK = "[secret removed]";
var SHAPES = [
  { kind: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { kind: "anthropic/openai key", re: /\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "github token", re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{30,}\b/g },
  { kind: "github token", re: /\bgithub_pat_[A-Za-z0-9_]{30,}/g },
  { kind: "gitlab token", re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { kind: "npm token", re: /\bnpm_[A-Za-z0-9]{30,}\b/g },
  { kind: "aws key id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "stripe key", re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: "twilio key", re: /\bSK[0-9a-fA-F]{32}\b/g },
  { kind: "google api key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  // A URL with a password before the host (the user part may be empty): keep scheme and host.
  { kind: "url credentials", re: /\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:)(?!\[secret)[^/\s@]+(?=@)/gi, keep: 1 },
  // Authorization headers: keep the header name and scheme word.
  {
    kind: "authorization header",
    re: /\b(Authorization\s*[:=]\s*["']?(?:Bearer\s+|Basic\s+|Token\s+|token\s+|Digest\s+)?)(?!\[secret)[A-Za-z0-9._~+/=-]{8,}/g,
    keep: 1
  },
  {
    kind: "bearer token",
    re: /\b([Bb]earer\s+)(?!\[secret)(?:[A-Za-z0-9._~+/-]{20,}|(?=[A-Za-z._~+/-]*\d)[A-Za-z0-9._~+/-]{12,})=*/g,
    keep: 1
  },
  // curl -u user:pass / --user user:pass / sshpass -p pass / mysql -ppass / --password=pass
  { kind: "command credentials", re: /(\s(?:-u|--user)\s+["']?[^\s:"']+:)(?!\[secret)[^\s"']+/g, keep: 1 },
  { kind: "command credentials", re: /(\bsshpass\s+-p\s*)(?!\[secret)\S+/g, keep: 1 },
  { kind: "command credentials", re: /(\b(?:mysql|mysqldump|mariadb)\b[^\n]*?\s-p)(?!\[secret)[^\s-]\S*/g, keep: 1 },
  { kind: "command credentials", re: /(--(?:password|passwd|token|api-key|secret)[= ]\s*["']?)(?!\[secret)[^\s"']{4,}/gi, keep: 1 }
];
var SECRET_WORD = "(?:password|passwd|passphrase|passcode|pass(?![a-z])|pwd(?![a-z])|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth[_-]?key|credentials?|signing[_-]?key)";
var ASSIGNMENT = new RegExp(
  `(\\b[A-Za-z0-9_.-]*?${SECRET_WORD}[A-Za-z0-9_.-]*["']?\\s*(?::|=|=>|:=)\\s*)(?:"([^"\\n]*)"|'([^'\\n]*)'|([^\\s"',;}{)\\]\\[<(]+))`,
  "gi"
);
var PROSE = new RegExp(`(\\b${SECRET_WORD}\\s+(?:is|was)\\s+)(["']?)(?!\\[secret)([^\\s"',;\\[]{6,})\\2`, "gi");
var HARMLESS_VALUE = /^(?:true|false|null|nil|none|undefined|required|optional|string|number|boolean|empty|redacted|changeme|example|placeholder|<[^>]*>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|process\.env\.[A-Za-z_][A-Za-z0-9_]*|os\.environ.*|env\(.*|\*+|x+|\.\.\.)$/i;
function secretValue(value, quoted, after) {
  if (value.length < 4 || value.includes(MARK) || HARMLESS_VALUE.test(value)) return false;
  if (after.startsWith("(")) return false;
  if (/^[A-Za-z_]+(?:\.[A-Za-z_]+)+$/.test(value)) return false;
  if (/[^A-Za-z]/.test(value)) return true;
  return quoted ? value.length >= 8 : value.length >= 16;
}
var LONG_RUN = /[A-Za-z0-9+/_=.-]{32,}/g;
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
function wordy(seg) {
  const ps = seg.split(/[_\-.]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])/).filter(Boolean);
  if (ps.length === 0) return true;
  let good = 0;
  let total = 0;
  for (const p of ps) {
    total += p.length;
    if (/^[A-Za-z]{3,}$/.test(p) && /[aeiouy]/i.test(p) || /^\d+$/.test(p)) good += p.length;
  }
  return total / ps.length >= 3.5 && good / total >= 0.8;
}
var HASH_CONTEXT = /(?:commit|sha|revision|rev|hash|checksum|digest|md5|integrity|etag|object\s*id|merge)\W{0,3}(?:\w+\W{1,3}){0,2}$/i;
var KEY_CONTEXT = /(?:key|token|secret|passw|pwd|auth|credential|signature|bearer|api)\w*\W{0,3}(?:\w+\W{1,3}){0,2}$/i;
function secretRun(run, before) {
  if (/sha(?:1|256|384|512)-$/i.test(before) || /^sha(?:1|256|384|512)-/i.test(run)) return false;
  const hex = run.replace(/^0x/, "");
  if (/^[0-9a-f]+$/i.test(hex)) {
    if (KEY_CONTEXT.test(before)) return true;
    if (HASH_CONTEXT.test(before)) return false;
    if (hex.length === 40) return false;
    return /[0-9]/.test(hex) && /[a-f]/i.test(hex);
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(run)) return KEY_CONTEXT.test(before);
  const segments = run.split(/[/.]+/).filter(Boolean);
  if (segments.length > 1) {
    if (segments.every((s) => s.length < 8 || wordy(s))) return false;
    return segments.some((s) => s.length >= 16 && !wordy(s) && entropy(s) > 3.5);
  }
  if (wordy(run)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(run)).length;
  if (classes < 2) return false;
  return entropy(run) > 4 || KEY_CONTEXT.test(before) && entropy(run) > 3.5;
}
var HARMLESS_ENV = /^(?:true|false|yes|no|on|off|null|none|development|production|staging|test|debug|info|warn|error|localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;
var SECRET_ENV_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIALS?|AUTH)(?:_|$)/i;
var NOT_SECRET_ENV_NAME = /^(?:PWD|OLDPWD|SSH_AUTH_SOCK|XAUTHORITY|GPG_AGENT_INFO|KEYTIMEOUT|.*_PATH|.*_DIR|.*_FILE)$/i;
function usefulValue(v) {
  return v.length >= 8 && !HARMLESS_ENV.test(v) && !/^\d+$/.test(v) && !/^[~.]?\.?\/[\w./-]*$/.test(v) && !v.includes(MARK);
}
function envFiles(projectRoot2) {
  const out = [];
  const scan = (dir, depth) => {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (/^\.env(?:\..+)?$/.test(name)) {
        if (!/\.(?:example|sample|template|dist)$/.test(name)) out.push(join(dir, name));
      } else if (depth === 0 && !name.startsWith(".") && name !== "node_modules" && name !== "vendor") {
        try {
          if (statSync(join(dir, name)).isDirectory()) scan(join(dir, name), 1);
        } catch {
        }
      }
    }
  };
  scan(projectRoot2, 0);
  return out;
}
function readEnvValues(projectRoot2, env = process.env) {
  const values = /* @__PURE__ */ new Set();
  for (const [name, v] of Object.entries(env)) {
    if (v && SECRET_ENV_NAME.test(name) && !NOT_SECRET_ENV_NAME.test(name) && usefulValue(v)) values.add(v);
  }
  if (projectRoot2) {
    for (const file of envFiles(projectRoot2)) {
      let body;
      try {
        body = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const line of body.split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/.exec(line);
        if (!m) continue;
        let v = (m[1] ?? "").trim();
        if (v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
        else v = v.replace(/\s+#.*$/, "");
        if (usefulValue(v)) values.add(v);
      }
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}
var cache = /* @__PURE__ */ new Map();
function contextFor(projectRoot2) {
  const files = projectRoot2 ? envFiles(projectRoot2) : [];
  const stamp = files.map((f) => {
    try {
      return `${f}:${statSync(f).mtimeMs}`;
    } catch {
      return f;
    }
  }).join("|");
  const key = projectRoot2 ?? "";
  const hit = cache.get(key);
  if (hit && hit.stamp === stamp) return hit.ctx;
  const ctx = { envValues: readEnvValues(projectRoot2) };
  cache.set(key, { stamp, ctx });
  return ctx;
}
function scrub(input, ctx = { envValues: [] }) {
  const redactions = [];
  let text2 = input;
  const hit = (kind) => redactions.push({ kind });
  for (const v of ctx.envValues) {
    if (text2.includes(v)) {
      text2 = text2.split(v).join(MARK);
      hit("known secret value");
    }
  }
  for (const d of SHAPES) {
    text2 = text2.replace(d.re, (...args) => {
      hit(d.kind);
      const kept = args.slice(1, 1 + (d.keep ?? 0)).map((g) => typeof g === "string" ? g : "");
      return kept.join("") + MARK;
    });
  }
  text2 = text2.replace(
    ASSIGNMENT,
    (whole, prefix, dq, sq, bare, offset, all) => {
      const value = dq ?? sq ?? bare ?? "";
      if (!secretValue(value, dq !== void 0 || sq !== void 0, all.slice(offset + whole.length))) return whole;
      hit("secret assignment");
      const quote = dq !== void 0 ? '"' : sq !== void 0 ? "'" : "";
      return `${prefix}${quote}${MARK}${quote}`;
    }
  );
  text2 = text2.replace(PROSE, (whole, prefix, quote, value, offset, all) => {
    if (!/[^A-Za-z]/.test(value) || !secretValue(value, quote !== "", all.slice(offset + whole.length))) return whole;
    hit("secret in prose");
    return `${prefix}${quote}${MARK}${quote}`;
  });
  if (!ctx.noEntropy) {
    text2 = text2.replace(LONG_RUN, (run, offset, all) => {
      if (!secretRun(run, all.slice(Math.max(0, offset - 40), offset))) return run;
      hit("high-entropy string");
      return MARK;
    });
  }
  return { text: text2, redactions };
}
var STRUCTURAL = /* @__PURE__ */ new Set(["id", "when", "status", "kind", "who", "session", "type", "mode", "version", "supersededBy", "supersedes", "at"]);
function scrubDeep(value, ctx, out = [], key) {
  if (typeof value === "string") {
    if (key && STRUCTURAL.has(key)) return value;
    const r = scrub(value, ctx);
    out.push(...r.redactions);
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, ctx, out, key));
  if (value && typeof value === "object") {
    const res = {};
    for (const [k, v] of Object.entries(value)) res[k] = scrubDeep(v, ctx, out, k);
    return res;
  }
  return value;
}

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

// src/util/log.ts
function audit(root, entry) {
  try {
    const p = memoryPaths(root);
    if (!existsSync2(p.dir)) return;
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

// src/store/store.ts
import { closeSync, existsSync as existsSync3, fsyncSync, mkdirSync, openSync, readFileSync as readFileSync2, renameSync, statSync as statSync2, writeFileSync, writeSync } from "node:fs";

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
    if (!isObj(e) || !isObj(e.match) || e.mode !== "remind" && e.mode !== "block") return "bad enforce";
  }
  return null;
}
function normalize(r, fallbackWhen) {
  if (!isObj(r)) return r;
  const { stats: _stats, ...rest } = r;
  const out = { who: "user", kind: "decision", status: "active", scope: {}, ...rest };
  if (!isStr(out.id) || !out.id) out.id = isStr(r.text) ? textId(r.text) : out.id;
  if (!isStr(out.when) || !out.when) out.when = fallbackWhen;
  if (isObj(out.enforce)) {
    const { violations: _v, ...enf } = out.enforce;
    out.enforce = enf;
  }
  return out;
}
var B32 = "abcdefghijkmnpqrstuvwxyz23456789";
function textId(text2) {
  let h1 = 2166136261;
  let h2 = 16777619;
  for (let i = 0; i < text2.length; i++) {
    const c = text2.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2166136261) >>> 0;
  }
  let s = "r_";
  for (let i = 0; i < 4; i++) s += B32[h1 >>> i * 5 & 31];
  for (let i = 0; i < 4; i++) s += B32[h2 >>> i * 5 & 31];
  return s;
}

// src/store/store.ts
function readStore(paths) {
  if (!existsSync3(paths.rules)) return { rules: [], invalid: [], readOnly: false };
  let raw;
  let mtime;
  try {
    raw = JSON.parse(readFileSync2(paths.rules, "utf8"));
    mtime = statSync2(paths.rules).mtime.toISOString();
  } catch {
    return { rules: [], invalid: [], readOnly: "rules.json is not valid JSON (a merge conflict?)" };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { rules: [], invalid: [], readOnly: "rules.json is not an object with a rules list" };
  const file = raw;
  if (typeof file.version !== "number" || !Array.isArray(file.rules))
    return { rules: [], invalid: [], readOnly: "rules.json needs a numeric version and a rules list" };
  if (file.version > STORE_VERSION) return { rules: [], invalid: [], readOnly: `rules.json is format ${file.version}, newer than this plugin` };
  const rules = [];
  const invalid = [];
  for (const rec of file.rules) {
    const r = normalize(rec, mtime);
    const problem = ruleProblem(r);
    if (problem) invalid.push({ record: rec, problem });
    else rules.push(r);
  }
  return { rules, invalid, readOnly: false };
}
function load(root) {
  return readStore(memoryPaths(root));
}

// src/hooks/session-start.ts
var sessionStart = (_payload, root) => {
  const store = load(root);
  if (store.readOnly) {
    return context(
      "SessionStart",
      `never-say-it-twice: project memory is paused: ${store.readOnly}. Nothing will be remembered until .claude/memory/rules.json is fixed. Tell the user once.`
    );
  }
  const active = store.rules.filter((r) => r.status === "active");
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
var KNOWN_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
var SERVER_INFO = { name: "never-say-it-twice", version: "0.1.0" };
function dispatch(req, root, tools = TOOLS) {
  const id = req.id ?? null;
  const isNotification = req.id === void 0;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  switch (req.method) {
    case "initialize": {
      const asked = req.params?.protocolVersion;
      const version = typeof asked === "string" && KNOWN_PROTOCOLS.includes(asked) ? asked : PROTOCOL;
      return ok({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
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
