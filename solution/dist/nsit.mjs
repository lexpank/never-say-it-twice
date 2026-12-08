// src/util/log.ts
import { existsSync as existsSync3 } from "node:fs";

// src/store/persist.ts
import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, readFileSync as readFileSync2, renameSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";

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
  if (!optStrArr(s.paths) || !optStrArr(s.tools) || !optStrArr(s.commands) || !optStrArr(s.topics) || !optStrArr(s.within)) return "bad scope";
  if (r.expires !== void 0 && (!isObj(r.expires) || !isStr(r.expires.type) || !EXPIRY.includes(r.expires.type)))
    return "bad expires";
  if (r.ended !== void 0 && (!isObj(r.ended) || !isStr(r.ended.at) || !isStr(r.ended.why))) return "bad ended";
  if (r.backedBy !== void 0 && (!isStr(r.backedBy) || !r.backedBy)) return "bad backedBy";
  if (r.source !== void 0) {
    const o = r.source;
    if (!isObj(o) || !isStr(o.file) || !o.file || o.file.length > 300 || /^(?:\/|[A-Za-z]:)/.test(o.file) || o.file.split(/[\\/]/).includes("..") || typeof o.line !== "number" || !Number.isInteger(o.line) || o.line < 1 || !isStr(o.hash) || !/^[0-9a-f]{40}$/.test(o.hash)) return "bad source";
  }
  if (r.probation !== void 0 && typeof r.probation !== "boolean") return "bad probation";
  if (!optStrArr(r.anchors) || !optStrArr(r.supersedes)) return "bad anchors/supersedes";
  if (r.enforce !== void 0) {
    const e = r.enforce;
    if (!isObj(e) || e.match !== void 0 && !isObj(e.match) || e.mode !== "remind" && e.mode !== "block" || e.lowered !== void 0 && typeof e.lowered !== "boolean" || e.derived !== void 0 && typeof e.derived !== "boolean") return "bad enforce";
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
function textId(text3) {
  let h1 = 2166136261;
  let h2 = 16777619;
  for (let i = 0; i < text3.length; i++) {
    const c = text3.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2166136261) >>> 0;
  }
  let s = "r_";
  for (let i = 0; i < 4; i++) s += B32[h1 >>> i * 5 & 31];
  for (let i = 0; i < 4; i++) s += B32[h2 >>> i * 5 & 31];
  return s;
}
function sortRules(rules) {
  return [...rules].sort((a, b) => a.when < b.when ? -1 : a.when > b.when ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// src/enforce/saferegex.ts
import { setFlagsFromString } from "node:v8";
setFlagsFromString("--enable-experimental-regexp-engine");
var LINEAR = (() => {
  try {
    new RegExp("a", "l");
    return true;
  } catch {
    return false;
  }
})();
var MAX_PATTERN = 200;
var MAX_OPEN_ENDED = 2;
var WORDS_TAIL = String.raw`(?:\s+\S+)*`;
var WRAPPER_PREFIX = `(?:^|&&|\\|\\||[;|\\n])\\s*(?:(?:sudo|time|env|[A-Za-z_]\\w*=(?:'[^']*'|"[^"]*"|\\S*))\\s+)*(?:\\S*\\/)?`;
function patternProblem(pattern) {
  const p = pattern.split(WORDS_TAIL).join("").split(WRAPPER_PREFIX).join("");
  if (p.length > MAX_PATTERN) return `longer than ${MAX_PATTERN} characters`;
  try {
    new RegExp(pattern, LINEAR ? "l" : "");
  } catch (e) {
    return /linear time/.test(e.message) ? "uses a lookahead or a backreference, which cannot be matched in linear time (a lookbehind or plain (?:\\s|$) forms are fine)" : `not a valid regular expression: ${e.message}`;
  }
  return LINEAR ? void 0 : heuristicProblem(p);
}
function heuristicProblem(p) {
  const stack = [{ q: false, alt: false, start: 0 }];
  let open = 0, worst = 0, last = "";
  const quant = (at2) => {
    const c = p[at2];
    if (c === "*" || c === "+") return 1;
    if (c === "?") return -1;
    const m2 = c === "{" ? /^\{(\d+)(,(\d*))?\}/.exec(p.slice(at2)) : null;
    return m2 ? m2[2] && !m2[3] ? 1 : -1 : 0;
  };
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "\\") {
      if (/[1-9k]/.test(p[i + 1] ?? "")) return "uses a backreference";
      last = "a";
      i++;
    } else if (c === "[") {
      for (i++; i < p.length && p[i] !== "]"; i++) if (p[i] === "\\") i++;
      last = "a";
    } else if (c === "(") {
      stack.push({ q: false, alt: false, start: i });
      last = "(";
    } else if (c === "|") {
      stack.at(-1).alt = true;
      if (stack.length === 1) worst = Math.max(worst, open), open = 0;
      last = "";
    } else if (c === ")") {
      const g = stack.pop();
      if (!g || !stack.length) return "unbalanced parentheses";
      const k = quant(i + 1);
      if (k > 0 && (g.q || g.alt)) return "a repeated group that holds a quantifier, an optional part or alternatives (nested quantifiers)";
      if (k > 0) open++;
      stack.at(-1).q ||= g.q || k !== 0;
      stack.at(-1).alt ||= g.alt;
      last = ")";
    } else if ((c === "*" || c === "+" || c === "?" || c === "{" && quant(i) !== 0) && last !== "(" && last !== "q") {
      if (last !== ")" && c !== "?") open++;
      if (last !== ")") stack.at(-1).q = true;
      if (c === "{") i = p.indexOf("}", i);
      last = "q";
    } else last = c === "?" || c === "*" || c === "+" ? last : c;
  }
  if (stack.length > 1) return "unbalanced parentheses";
  return Math.max(worst, open) > MAX_OPEN_ENDED ? `more than ${MAX_OPEN_ENDED} open-ended quantifiers (* + {n,})` : void 0;
}
var cache = /* @__PURE__ */ new Map();
function safeRegex(pattern) {
  if (!cache.has(pattern)) cache.set(pattern, patternProblem(pattern) ? void 0 : new RegExp(pattern, LINEAR ? "l" : ""));
  return cache.get(pattern);
}
var MAX_SUBJECT = 2048;
function testCapped(re, subject) {
  if (subject.length <= MAX_SUBJECT) return re.test(subject);
  return subject.split(/[;&|\n]+/).some((part) => re.test(part.slice(0, MAX_SUBJECT)));
}

// src/recall/format.ts
var readable = (p) => p.split(WRAPPER_PREFIX).join("").split(WORDS_TAIL).join(" \u2026").replace(/\(\?:\\s\|\$\)$/, "").replace(/\\b/g, "").replace(/\\s[+*?]?/g, " ").replace(/\\[dwSDW][+*?]?/g, "\u2026").replace(/\\(.)/g, "$1");
function describeScope(r) {
  const s = r.scope;
  const parts = [];
  if (s.paths?.length) parts.push(s.paths.join(", "));
  if (s.tools?.length) parts.push(`tools ${s.tools.join(", ")}`);
  if (s.commands?.length) parts.push(`commands ${s.commands.map((c) => `\`${readable(c)}\``).join(", ")}`);
  return parts.length ? parts.join("; ") : "whole project";
}
function describeExpiry(r) {
  const e = r.expires;
  if (!e) return "";
  switch (e.type) {
    case "date":
      return `until ${e.at.slice(0, 10)}`;
    case "until-merged":
      return `until ${e.branch} is merged`;
    case "until-file-gone":
      return `until ${e.path} is gone`;
    case "manual":
      return "until told otherwise";
  }
}
function contextLine(r) {
  const meta = [r.why ? `why: ${r.why}` : "", r.probation ? "learned" : "", `${r.who}, ${r.when.slice(0, 10)}`, describeExpiry(r)].filter(Boolean).join("; ");
  return `- ${r.text} (${meta}) [${r.id}]`;
}

// src/store/rulesmd.ts
var ENDED_SHOWN = 10;
var one = (t) => t.replace(/\s+/g, " ").trim();
function heading(r) {
  const s = r.scope;
  if (s.paths?.length) return `1${s.paths.join(", ")}`;
  if (s.commands?.length) return `2Commands: ${s.commands.map(readable).join(", ")}`;
  if (s.tools?.length) return `3Tools: ${s.tools.join(", ")}`;
  return "";
}
function render(rules) {
  const out = ["# Project rules (never-say-it-twice)", "<!-- generated from rules.json; edit with /remember, /forget, update_rule -->"];
  const live2 = rules.filter((r) => r.status === "active");
  const groups = /* @__PURE__ */ new Map();
  for (const r of live2) groups.set(heading(r), [...groups.get(heading(r)) ?? [], r]);
  for (const key of [...groups.keys()].sort()) {
    out.push("", `## ${key ? key.slice(1) : "Everywhere"}`);
    for (const r of groups.get(key).sort((a, b) => a.id < b.id ? -1 : 1)) {
      const meta = [`${r.who}, ${r.when.slice(0, 10)}`, describeExpiry(r), r.id].filter(Boolean).join(" \xB7 ");
      out.push(`- ${one(r.text)}${r.why ? ` \u2014 why: ${one(r.why)}` : ""} \xB7 ${meta}`);
    }
  }
  const ended = rules.filter((r) => r.status !== "active" && r.ended).sort((a, b) => a.ended.at < b.ended.at ? 1 : a.ended.at > b.ended.at ? -1 : a.id < b.id ? -1 : 1).slice(0, ENDED_SHOWN);
  if (ended.length) out.push("", "## Ended", ...ended.map((r) => `- ~~${one(r.text)}~~ \u2014 ${r.status} ${r.ended.at.slice(0, 10)}${r.ended.why ? ` (${one(r.ended.why)})` : ""}`));
  return out.join("\n") + "\n";
}

// src/secrets/scrub.ts
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

// src/util/memo.ts
var scope;
var memoOn = (on) => void (scope = on ? /* @__PURE__ */ new Map() : void 0);
function once(key, make) {
  if (!scope) return make();
  if (!scope.has(key)) scope.set(key, make());
  return scope.get(key);
}

// src/secrets/scrub.ts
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
  const segments2 = run.split(/[/.]+/).filter(Boolean);
  if (segments2.length > 1) {
    if (segments2.every((s) => s.length < 8 || wordy(s))) return false;
    return segments2.some((s) => s.length >= 16 && !wordy(s) && entropy(s) > 3.5);
  }
  if (wordy(run)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(run)).length;
  if (classes < 2) return false;
  return entropy(run) > 4 || KEY_CONTEXT.test(before) && entropy(run) > 3.5;
}
var HARMLESS_ENV = /^(?:true|false|yes|no|on|off|null|none|development|production|staging|test|debug|info|warn|error|localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;
var SECRET_ENV_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|PIN|OTP|SALT|COOKIE|SIGNATURE|CREDENTIALS?|AUTH|PRIVATE)(?:_|\d|$)/i;
var NOT_SECRET_ENV_NAME = /^(?:PWD|OLDPWD|SSH_AUTH_SOCK|XAUTHORITY|GPG_AGENT_INFO|KEYTIMEOUT|.*ASKPASS.*|.*_PATH|.*_DIR|.*_FILE)$/i;
function usefulValue(v) {
  return v.length >= 4 && !HARMLESS_ENV.test(v) && !MARK.includes(v) && !v.includes(MARK);
}
var ENV_FILE = /^(?:\.env(?:\..+)?|\.envrc)$/;
var SAMPLE_ENV = /\.(?:example|sample|template|dist)$/;
var SKIP_DIRS = /* @__PURE__ */ new Set([".git", "node_modules", "vendor", "dist", "build", ".venv", "target", "venv", "env", ".next", "coverage", "__pycache__", ".cache"]);
var MAX_DEPTH = 6;
var MAX_DIRS = 3e3;
function walkEnv(projectRoot2) {
  const out = [];
  let queue = [projectRoot2];
  let dirs = 0;
  for (let depth = 0; depth <= MAX_DEPTH && queue.length; depth++) {
    const next = [];
    for (const dir of queue) {
      if (dirs++ >= MAX_DIRS) return out;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) next.push(join(dir, e.name));
        } else if (ENV_FILE.test(e.name) && !SAMPLE_ENV.test(e.name)) out.push(join(dir, e.name));
      }
    }
    queue = next;
  }
  return out;
}
var walks = /* @__PURE__ */ new Map();
var mtimes = (paths) => paths.map((p) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}).join(",");
function envFiles(projectRoot2) {
  const hit = walks.get(projectRoot2);
  const dirs = (files2) => [projectRoot2, ...new Set(files2.map(dirname))];
  if (hit && Date.now() - hit.at < 3e4 && hit.stamp === mtimes(dirs(hit.files))) return hit.files;
  const files = walkEnv(projectRoot2);
  walks.set(projectRoot2, { at: Date.now(), stamp: mtimes(dirs(files)), files });
  return files;
}
function parseDotenv(body) {
  const out = [];
  const lines = body.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const m2 = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*/.exec(lines[n] ?? "");
    if (!m2) continue;
    const rest = (lines[n] ?? "").slice(m2[0].length);
    const q2 = rest[0];
    if (q2 === '"' || q2 === "'" || q2 === "`") {
      const start = n;
      let buf = rest.slice(1);
      let end = closeAt(buf, q2);
      while (end < 0 && n + 1 < lines.length) {
        buf += "\n" + lines[++n];
        end = closeAt(buf, q2);
      }
      if (end < 0) {
        n = start;
        out.push({ name: m2[1], value: rest.trim() }, { name: m2[1], value: rest.slice(1).trim() });
        continue;
      }
      const raw = buf.slice(0, end);
      out.push({ name: m2[1], value: raw }, { name: m2[1], value: raw.trim() });
      if (q2 === '"') out.push({ name: m2[1], value: raw.replace(/\\(["\\n])/g, (_, c) => c === "n" ? "\n" : c) });
    } else {
      out.push({ name: m2[1], value: rest.replace(/\s+#.*$/, "").trim() });
    }
  }
  return out;
}
function closeAt(s, q2) {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && q2 === '"') i++;
    else if (s[i] === q2) return i;
  }
  return -1;
}
function pieces(v) {
  const out = /* @__PURE__ */ new Set([v, v.trim(), encodeURIComponent(v)]);
  const strong = /* @__PURE__ */ new Set();
  for (const line of v.split("\n")) out.add(line.trim());
  try {
    const u = new URL(v);
    for (const x of [u.username, u.password]) if (x) for (const y of [x, decodeURIComponent(x)]) strong.add(y);
  } catch {
  }
  if (/^\s*[{[]/.test(v))
    try {
      const walk2 = (x) => typeof x === "string" ? void out.add(x) : x && typeof x === "object" ? Object.values(x).forEach(walk2) : void 0;
      walk2(JSON.parse(v));
    } catch {
    }
  for (const part of v.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[:@/?#&=,;"'{}\s]+/)) if (part.length >= 6) out.add(part);
  return [...out, ...strong].map((x) => [x, strong.has(x)]);
}
var plainSecret = (v) => v.length >= 8 && !/^[A-Za-z]+$/.test(v) && !/^\d+$/.test(v) && !/^(?:[A-Za-z]:)?[\\/.~]|^[\w.-]+(?:\/[\w.-]+)+\/?$/.test(v) && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(v);
function readEnv(projectRoot2, env) {
  const found2 = /* @__PURE__ */ new Map();
  const add = (name, v) => {
    const secretNamed = SECRET_ENV_NAME.test(name) && !NOT_SECRET_ENV_NAME.test(name);
    for (const [x, strong] of pieces(v)) if (usefulValue(x) && (strong || secretNamed || plainSecret(x)) && !found2.has(x)) found2.set(x, name);
  };
  for (const [name, v] of Object.entries(env)) {
    if (v && (SECRET_ENV_NAME.test(name) && !NOT_SECRET_ENV_NAME.test(name) || /(?:URL|URI|DSN)$/i.test(name) && /:\/\/[^/\s@]*:[^/\s@]+@/.test(v))) add(name, v);
  }
  if (projectRoot2) {
    for (const file3 of envFiles(projectRoot2)) {
      try {
        for (const { name, value } of parseDotenv(readFileSync(file3, "utf8"))) add(name, value);
      } catch {
      }
    }
  }
  return found2;
}
var cache2 = /* @__PURE__ */ new Map();
var contextFor = (projectRoot2) => once(`scrub:${projectRoot2}`, () => buildContext(projectRoot2));
function buildContext(projectRoot2) {
  const files = projectRoot2 ? envFiles(projectRoot2) : [];
  const stamp = files.map((f) => {
    try {
      return `${f}:${statSync(f).mtimeMs}`;
    } catch {
      return f;
    }
  }).join("|");
  const key = projectRoot2 ?? "";
  const hit = cache2.get(key);
  if (hit && hit.stamp === stamp) return hit.ctx;
  const found2 = readEnv(projectRoot2, process.env);
  const ctx = { envValues: [...found2.keys()].sort((a, b) => b.length - a.length), envNames: Object.fromEntries(found2) };
  cache2.set(key, { stamp, ctx });
  return ctx;
}
var escapeRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function knownRe(v) {
  return v.length < 8 ? new RegExp(`(?:(?<![A-Za-z0-9])|(?<=\\\\[nrt0])|(?<=%[0-9A-Fa-f]{2}))${escapeRe(v)}(?![A-Za-z0-9])`, "g") : new RegExp(escapeRe(v), "g");
}
function containsKnown(text3, ctx) {
  for (const v of ctx.envValues) if (knownRe(v).test(text3)) return ctx.envNames?.[v] ?? "an environment variable";
  return void 0;
}
function scrub(input, ctx = { envValues: [] }) {
  const redactions = [];
  let text3 = input;
  const hit = (kind) => redactions.push({ kind });
  for (const v of ctx.envValues) {
    const re = knownRe(v);
    if (re.test(text3)) {
      text3 = text3.replace(re, MARK);
      hit("known secret value");
    }
  }
  for (const d of SHAPES) {
    text3 = text3.replace(d.re, (...args) => {
      hit(d.kind);
      const kept = args.slice(1, 1 + (d.keep ?? 0)).map((g) => typeof g === "string" ? g : "");
      return kept.join("") + MARK;
    });
  }
  text3 = text3.replace(
    ASSIGNMENT,
    (whole, prefix, dq, sq, bare, offset, all) => {
      const value = dq ?? sq ?? bare ?? "";
      if (!secretValue(value, dq !== void 0 || sq !== void 0, all.slice(offset + whole.length))) return whole;
      hit("secret assignment");
      const quote = dq !== void 0 ? '"' : sq !== void 0 ? "'" : "";
      return `${prefix}${quote}${MARK}${quote}`;
    }
  );
  text3 = text3.replace(PROSE, (whole, prefix, quote, value, offset, all) => {
    if (!/[^A-Za-z]/.test(value) || !secretValue(value, quote !== "", all.slice(offset + whole.length))) return whole;
    hit("secret in prose");
    return `${prefix}${quote}${MARK}${quote}`;
  });
  if (!ctx.noEntropy) {
    text3 = text3.replace(LONG_RUN, (run, offset, all) => {
      if (!secretRun(run, all.slice(Math.max(0, offset - 40), offset))) return run;
      hit("high-entropy string");
      return MARK;
    });
  }
  return { text: text3, redactions };
}
var ISO = (v) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v));
var RULE_ID = (v) => /^r_[a-z2-9]{8}$/.test(v);
var ENUM = (v) => /^(?:user|claude|failure|decision|constraint|lesson|preference|active|expired|stale|superseded|retired|date|until-merged|until-file-gone|manual|remind|block)$/.test(v);
var STRUCTURAL = {
  id: RULE_ID,
  supersededBy: RULE_ID,
  supersedes: RULE_ID,
  when: ISO,
  at: ISO,
  lastSurfaced: ISO,
  firstAt: ISO,
  lastAt: ISO,
  status: ENUM,
  kind: ENUM,
  who: ENUM,
  type: ENUM,
  mode: ENUM
};
function scrubDeep(value, ctx, out = [], strict = false, key) {
  if (typeof value === "string") {
    if (!strict && key && STRUCTURAL[key]?.(value)) return value;
    const r = scrub(value, ctx);
    out.push(...r.redactions);
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, ctx, out, strict, key));
  if (value && typeof value === "object") {
    const res = {};
    for (const [k, v] of Object.entries(value)) {
      const kr = scrub(k, ctx);
      if (kr.text !== k) out.push(...kr.redactions);
      else res[k] = scrubDeep(v, ctx, out, strict, k);
    }
    return res;
  }
  return value;
}
function scrubClip(text3, n, root, tail = "...") {
  const t = scrub(text3, contextFor(root)).text;
  return t.length > n ? t.slice(0, n - tail.length) + tail : t;
}
function mostlySecret(scrubbed) {
  const words3 = scrubbed.split(MARK).join(" ").match(/[A-Za-z]{2,}/g) ?? [];
  return words3.length < 3;
}

// src/store/persist.ts
function atomicWrite(path, body) {
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, body);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}
var freeText = (r) => [
  r.text,
  r.why ?? "",
  ...Object.values(r.scope).flat(),
  ...r.anchors ?? [],
  r.backedBy ?? "",
  r.ended?.why ?? "",
  r.source?.file ?? "",
  ...r.expires && "branch" in r.expires ? [r.expires.branch] : [],
  ...r.expires && "path" in r.expires ? [r.expires.path] : [],
  ...Object.values(r.enforce?.match ?? {}).flat()
].filter((x) => typeof x === "string");
var regexesCompile = (r) => [...r.scope.commands ?? [], ...r.enforce?.match?.commands ?? []].every((c) => {
  try {
    return !!new RegExp(c);
  } catch {
    return false;
  }
});
function scrubRule(r, ctx, out, before) {
  const bad = (c) => scrub(c, ctx).text !== c;
  const sc = r.scope.commands, mc = r.enforce?.match?.commands;
  const had = /* @__PURE__ */ new Set([...before?.scope.commands ?? [], ...before?.enforce?.match?.commands ?? []]);
  if ([...sc ?? [], ...mc ?? []].some((c) => !had.has(c) && bad(c))) return void 0;
  const x = structuredClone(r);
  delete x.source;
  delete x.scope.commands;
  if (x.enforce?.match) delete x.enforce.match.commands;
  const s = scrubDeep(x, ctx, out);
  if (r.source) s.source = r.source;
  const keep = sc?.filter((c) => !bad(c));
  if (keep?.length) s.scope.commands = keep;
  if (mc) {
    if (mc.some(bad)) delete s.enforce.match;
    else s.enforce.match.commands = mc;
  }
  return s;
}
var AUDIT_KEEP = /* @__PURE__ */ new Set(["event", "at", "rule", "id", "to", "tool", "hook", "added", "changed", "removed", "redactions", "rejectedAsSecret", "refused", "invalidKept", "violations", "olderThanDays"]);
var clip = (t, n) => typeof t === "string" ? t.slice(0, n) : t;
function clipText(v, n, keep, key) {
  if (typeof v === "string") return key && keep.has(key) ? v : v.slice(0, n);
  if (Array.isArray(v)) return v.map((x) => clipText(x, n, keep, key));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clipText(x, n, keep, k)]));
  return v;
}
var HEX = /^[0-9a-f]{7,64}$/;
function typePolicy(type, value, ctx, out) {
  const v = structuredClone(value);
  const known = (t) => typeof t === "string" && !!containsKnown(t, ctx);
  const clean3 = (x) => scrubDeep(x, ctx, out);
  switch (type) {
    case "session": {
      delete v.turn?.snippet;
      v.bash = (v.bash ?? []).filter((c) => !known(c)).map((c) => clean3(c).slice(0, 300));
      for (const a of Object.keys(v.failures ?? {})) v.failures[a] = v.failures[a].filter((f) => !known(f.command));
      for (const m2 of [v.denials, v.holds, v.grants]) for (const [k, e] of Object.entries(m2 ?? {})) if (!HEX.test(e?.fp)) delete m2[k];
      for (const m2 of [v.denials, v.holds]) for (const e of Object.values(m2 ?? {})) if (known(e.label)) e.label = "(withheld)";
      const s = clean3(v);
      for (const f of Object.values(s.failures ?? {}).flat()) if (f.command) f.command = clip(f.command, 300);
      for (const m2 of [s.denials, s.holds]) for (const e of Object.values(m2 ?? {})) e.label = clip(e.label, 360);
      for (const m2 of [s.holds, s.grants]) for (const e of Object.values(m2 ?? {})) e.reason = clip(e.reason, 120);
      return s;
    }
    case "failures": {
      for (const [sig, e] of Object.entries(v)) if (known(e.command) || known(e.error)) delete v[sig];
      const s = clean3(v);
      for (const e of Object.values(s)) e.command = clip(e.command, 300), e.error = clip(e.error, 300);
      return s;
    }
    case "stats": {
      for (const e of Object.values(v)) for (const a of [...e.violations ?? [], ...e.evidence ?? []]) if (known(a.action)) a.action = String(a.action).split(" ")[0] + " (withheld)";
      const s = clean3(v);
      for (const e of Object.values(s)) for (const a of [...e.violations ?? [], ...e.evidence ?? []]) a.action = clip(a.action, 200);
      return s;
    }
    case "curate": {
      v.lines = (v.lines ?? []).filter((l) => ![l.text, l.raw, l.part].some(known));
      if (v.hintKey !== void 0 && !/^(?:[0-9a-f]{12})?$/.test(v.hintKey)) delete v.hintKey;
      return clean3(v);
    }
    case "life": {
      const s = clean3(v);
      for (const x of Object.values(s.stale ?? {})) x.why = clip(x.why, 200);
      const hexes = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, x]) => HEX.test(x) && scrub(k, ctx).text === k && !known(k)));
      s.tips = hexes(v.tips);
      s.bases = hexes(v.bases);
      s.squash = Object.fromEntries(Object.entries(v.squash ?? {}).filter(([k, x]) => /^[0-9a-f]{7,64}\|[0-9a-f]{7,64}$/.test(k) && typeof x === "boolean"));
      return s;
    }
    default:
      return clean3(v);
  }
}
var same = (file3, text3) => existsSync(file3) && readFileSync2(file3, "utf8") === text3;
function persist(root, type, file3, value) {
  const ctx = contextFor(root);
  const redactions = [];
  const done = { rules: [], rejected: [], written: true, known: {}, redactions };
  switch (type) {
    case "rules": {
      const v = value;
      const was = new Map(v.before.map((r) => [r.id, JSON.stringify(r)]));
      let refused = false;
      for (const r of v.rules) {
        const fresh = was.get(r.id) !== JSON.stringify(r);
        const old = new Set(freeText(v.before.find((b) => b.id === r.id) ?? { text: "", scope: {} }));
        const name = fresh ? containsKnown(freeText(r).filter((t) => !old.has(t)).join("\n"), ctx) : void 0;
        if (name) done.known[r.id] = name;
        const scrubbed = name ? r : scrubRule(r, ctx, redactions, v.before.find((b) => b.id === r.id));
        if (!scrubbed) {
          done.rejected.push(r.id);
          refused = true;
          continue;
        }
        const secret = !name && scrubbed.text !== r.text && mostlySecret(scrubbed.text);
        if (name || secret || fresh && !regexesCompile(scrubbed)) {
          done.rejected.push(r.id);
          refused ||= fresh;
          continue;
        }
        const problem = ruleProblem(scrubbed);
        if (problem) throw new Error(`refusing to write an invalid rule (${problem})`);
        done.rules.push(scrubbed);
      }
      if (refused) return { ...done, written: false };
      const out = { version: v.version, rules: [...v.sort(done.rules).map(v.order), ...v.invalid.map((i) => scrubDeep(i, ctx, redactions, true))] };
      atomicWrite(file3, JSON.stringify(out, null, 2) + "\n");
      break;
    }
    case "rulesmd": {
      const md = scrub(render(value), ctx).text;
      if (!same(file3, md)) atomicWrite(file3, md);
      break;
    }
    case "audit":
      appendFileSync(file3, JSON.stringify(clipText(scrubDeep(value, ctx, redactions), 120, AUDIT_KEEP)) + "\n");
      break;
    default: {
      const text3 = JSON.stringify(typePolicy(type, value, ctx, redactions), null, type === "failures" ? 2 : type === "stats" ? 1 : void 0) + (type === "failures" || type === "life" ? "\n" : "");
      if (type !== "failures" || !same(file3, text3)) atomicWrite(file3, text3);
    }
  }
  return done;
}

// src/store/paths.ts
import { existsSync as existsSync2, realpathSync } from "node:fs";
import { basename, dirname as dirname2, isAbsolute, join as join2, relative, resolve, sep } from "node:path";
function projectRoot(cwd) {
  const fromEnv = process.env.CLAUDE_PROJECT_DIR;
  if (fromEnv) return resolve(fromEnv);
  const start = resolve(cwd ?? process.cwd());
  let dir = start;
  for (; ; ) {
    if (existsSync2(join2(dir, ".git"))) return dir;
    const up = dirname2(dir);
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
    rulesmd: join2(dir, "RULES.md"),
    lock: join2(dir, "rules.json.lock"),
    log: join2(dir, "log.jsonl"),
    state: join2(dir, "state"),
    gitignore: join2(dir, ".gitignore")
  };
}
var MEMORY_GITIGNORE = "# never-say-it-twice: rules.json is shared; these are per-machine\nlog.jsonl\nstate/\n*.lock\n*.tmp\n";
var inside = (rel) => !isAbsolute(rel) && rel.split(sep)[0] !== "..";
function relInside(root, file3) {
  const abs = resolve(root, file3);
  const roots = [resolve(root)];
  const files = [abs];
  try {
    roots.push(realpathSync(root));
  } catch {
  }
  try {
    files.push(join2(realpathSync(dirname2(abs)), basename(abs)));
  } catch {
  }
  for (const f of files) {
    for (const r of roots) {
      const rel = relative(r, f);
      if (inside(rel)) return rel.split(sep).join("/");
    }
  }
  return void 0;
}
function relativeTo(root, file3) {
  return relInside(root, file3) || void 0;
}

// src/util/log.ts
function audit(root, entry) {
  try {
    const p = memoryPaths(root);
    if (!existsSync3(p.dir)) return;
    persist(root, "audit", p.log, { at: (/* @__PURE__ */ new Date()).toISOString(), ...entry });
  } catch {
  }
}

// src/state/session.ts
import { existsSync as existsSync6, mkdirSync as mkdirSync4, readdirSync as readdirSync3, readFileSync as readFileSync7, statSync as statSync5, unlinkSync as unlinkSync2 } from "node:fs";
import { createHash as createHash2 } from "node:crypto";
import { join as join5 } from "node:path";

// src/store/lock.ts
import { closeSync as closeSync2, linkSync, openSync as openSync2, readFileSync as readFileSync3, renameSync as renameSync2, statSync as statSync2, unlinkSync, writeSync as writeSync2 } from "node:fs";
import { randomBytes as randomBytes2 } from "node:crypto";
var STALE_MS = 1e4;
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function tryAcquire(path, token) {
  try {
    const fd = openSync2(path, "wx");
    writeSync2(fd, token);
    closeSync2(fd);
    return true;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return false;
  }
}
function breakIfStale(path) {
  try {
    if (Date.now() - statSync2(path).mtimeMs <= STALE_MS) return;
    const aside = `${path}.${process.pid}.${randomBytes2(3).toString("hex")}.stale`;
    renameSync2(path, aside);
    if (Date.now() - statSync2(aside).mtimeMs <= STALE_MS) {
      try {
        linkSync(aside, path);
      } catch {
      }
    }
    unlinkSync(aside);
  } catch {
  }
}
var deadline = Infinity;
var setDeadline = (at2) => void (deadline = at2);
var waitBudget = (normal, cap = 300) => deadline === Infinity ? normal : Math.max(0, Math.min(cap, deadline - Date.now()));
function withLock(path, fn, timeoutMs = 2e3) {
  const token = `${process.pid} ${randomBytes2(4).toString("hex")} ${(/* @__PURE__ */ new Date()).toISOString()}
`;
  const deadline2 = Date.now() + timeoutMs;
  let wait = 5;
  while (!tryAcquire(path, token)) {
    breakIfStale(path);
    if (Date.now() > deadline2) throw new Error("store is busy (lock held)");
    sleep(wait + Math.random() * wait);
    wait = Math.min(wait * 2, 100);
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync3(path, "utf8") === token) unlinkSync(path);
    } catch {
    }
  }
}

// src/store/store.ts
import { existsSync as existsSync5, mkdirSync as mkdirSync3, readFileSync as readFileSync6, statSync as statSync4, writeFileSync } from "node:fs";
import { randomBytes as randomBytes3 } from "node:crypto";

// src/store/lifestate.ts
import { mkdirSync, readFileSync as readFileSync4 } from "node:fs";
import { join as join3 } from "node:path";
var file = (root) => join3(memoryPaths(root).state, "lifecycle.json");
function readLife(root) {
  let o = {};
  try {
    o = JSON.parse(readFileSync4(file(root), "utf8"));
  } catch {
  }
  return { ...o, stale: o.stale ?? {}, tips: o.tips ?? {}, bases: o.bases ?? {}, squash: o.squash ?? {} };
}
function writeLife(root, life) {
  mkdirSync(memoryPaths(root).state, { recursive: true });
  persist(root, "life", file(root), life);
}
function overlayStale(root, rules) {
  const { stale } = readLife(root);
  for (const r of rules) {
    const s = stale[r.id];
    if (s && r.status === "active") {
      r.status = "stale";
      r.ended = s;
    }
  }
  return rules;
}

// src/curate/claudemd.ts
import { existsSync as existsSync4, mkdirSync as mkdirSync2, readdirSync as readdirSync2, readFileSync as readFileSync5, statSync as statSync3 } from "node:fs";
import { createHash } from "node:crypto";
import { dirname as dirname3, join as join4 } from "node:path";

// .claude-plugin/plugin.json
var plugin_default = {
  name: "never-say-it-twice",
  version: "0.1.0",
  description: "A project memory for Claude Code: keeps decisions with who, when and why, brings each rule back only where it applies, expires rules when their condition is met, learns from failures, keeps CLAUDE.md clean, and blocks rules that keep getting broken.",
  author: {
    name: "Alexander"
  },
  license: "MIT",
  userConfig: {
    auto_approve_memory_tools: {
      type: "boolean",
      title: "Auto-approve memory tools",
      description: "Let Claude save and look up project rules without a permission prompt each time. Forgetting a rule, changing a rule and allowing a blocked action once always ask you. The tools only touch .claude/memory/ in the project, and every write is checked for secrets.",
      default: true
    },
    share_failures: {
      type: "boolean",
      title: "Share the failure log with the team",
      description: "Keep the log of failed commands in .claude/memory/failures.json, which you can commit, instead of a per-machine ignored file. Only scrubbed commands and error lines are stored.",
      default: false
    }
  }
};

// src/curate/claudemd.ts
var SKIP_DIRS2 = /* @__PURE__ */ new Set(["node_modules", "dist", "build", "out", "vendor", "coverage", "target", "venv", "__pycache__"]);
var MAX_FILES = 40;
var MAX_LINES = 400;
var isInstructionFile = (rel) => /(^|\/)CLAUDE\.md$/.test(rel) || /^\.claude\/rules\/.+\.md$/.test(rel);
var isFile = (p) => {
  try {
    return statSync3(p).isFile();
  } catch {
    return false;
  }
};
function findFiles(root) {
  const out = [];
  let visited = 0;
  const walk2 = (rel, depth) => {
    if (visited++ > 1500) return;
    let ents;
    try {
      ents = readdirSync2(join4(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.name === "CLAUDE.md" && (e.isFile() || e.isSymbolicLink() && isFile(join4(root, r)))) out.push(r);
      else if (e.isDirectory() && depth < 3 && !e.name.startsWith(".") && !SKIP_DIRS2.has(e.name)) walk2(r, depth + 1);
    }
  };
  walk2("", 0);
  if (existsSync4(join4(root, ".claude", "CLAUDE.md"))) out.push(".claude/CLAUDE.md");
  try {
    for (const n of readdirSync2(join4(root, ".claude", "rules"))) if (n.endsWith(".md")) out.push(`.claude/rules/${n}`);
  } catch {
  }
  const first = (f) => f === "CLAUDE.md" || f.startsWith(".claude/") ? 0 : 1;
  return out.sort((a, b) => first(a) - first(b) || (a < b ? -1 : 1)).slice(0, MAX_FILES);
}
var clean = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/\s+/g, " ").trim();
var nWords = (s) => s.split(/\s+/).filter(Boolean).length;
function parseLines(md, file3 = "") {
  const out = [];
  let fence = "";
  let log = false;
  let logLevel = 0;
  let comment = false;
  let front = false;
  md.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    if (i === 0 && t === "---") return void (front = true);
    if (front) return void (front = t !== "---");
    const f = /^(```|~~~)/.exec(t);
    if (fence) return void (f && t.startsWith(fence) && (fence = ""));
    if (f) return void (fence = f[1]);
    if (/<work-log>/.test(t)) return void (log = !/<\/work-log>/.test(t));
    if (log) return void (log = !/<\/work-log>/.test(t));
    if (comment) return void (comment = !t.includes("-->"));
    if (t.startsWith("<!--")) return void (comment = !t.includes("-->"));
    const h = /^(#{1,6})\s+(.*)$/.exec(t);
    if (h) {
      if (/work.?log/i.test(h[2])) logLevel = h[1].length;
      else if (logLevel && h[1].length <= logLevel) logLevel = 0;
      return;
    }
    if (logLevel || !t || t.startsWith("|") || t.startsWith(">") || /^([-*_]\s*){3,}$/.test(t)) return;
    const li = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(t);
    if (li) {
      const text3 = clean(li[1]);
      if (nWords(text3) >= 2) out.push({ file: file3, line: i + 1, text: text3, raw: t });
      return;
    }
    const parts = t.split(/(?<=[.!?])\s+/);
    for (const s of parts) {
      const text3 = clean(s);
      if (nWords(text3) >= 3) out.push({ file: file3, line: i + 1, text: text3, raw: t, ...parts.length > 1 ? { part: s } : {} });
    }
  });
  return out;
}
function loadedAtStart(root, file3) {
  if (file3 === "CLAUDE.md" || file3 === ".claude/CLAUDE.md") return true;
  if (!file3.startsWith(".claude/rules/")) return false;
  try {
    return !/^---\r?\n(?:(?!---)[\s\S])*?\bpaths\s*:/.test(readFileSync5(join4(root, file3), "utf8"));
  } catch {
    return false;
  }
}
var lineHash = (text3) => createHash("sha1").update(text3.split(/(`[^`]*`)/).map((p, i) => i % 2 ? p : p.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()).join("|")).digest("hex");
function sourceLine(root, r) {
  return r.source ? loadedLines(root).find((l) => l.hash === r.source.hash) : void 0;
}
var splitOutsideBraces = (s) => {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const c of s) {
    depth += c === "{" ? 1 : c === "}" ? -1 : 0;
    if (c === "," && depth <= 0) out.push(cur), cur = "";
    else cur += c;
  }
  return [...out, cur];
};
function frontPaths(root, file3) {
  if (!file3.startsWith(".claude/rules/")) return void 0;
  try {
    const m2 = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync5(join4(root, file3), "utf8"));
    const lines = m2?.[1].split(/\r?\n/) ?? [];
    const at2 = lines.findIndex((l) => /^paths\s*:/.test(l));
    if (at2 < 0) return void 0;
    const inline = lines[at2].replace(/^paths\s*:/, "").trim();
    const items = inline ? splitOutsideBraces(inline.replace(/^\[|\]$/g, "")) : lines.slice(at2 + 1).filter((l) => !/^\s*#/.test(l)).filter((l, i, a) => a.slice(0, i + 1).every((x) => /^\s*-\s/.test(x))).map((l) => l.replace(/^\s*-\s*/, ""));
    return items.map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  } catch {
    return void 0;
  }
}
var appliesHere = (root, file3) => loadedAtStart(root, file3) || !!frontPaths(root, file3);
function loadedLines(root) {
  const ok2 = /* @__PURE__ */ new Map();
  return scan(root).lines.filter((l) => ok2.get(l.file) ?? (ok2.set(l.file, appliesHere(root, l.file)), ok2.get(l.file))).map((l) => ({ ...l, hash: lineHash(l.part ?? l.text) }));
}
var sourceGoneWhy = (r) => `source line in ${r.source.file} changed or was removed`;
function overlaySource(root, rules) {
  let lines;
  for (const r of rules) {
    if (!r.source || r.status !== "active") continue;
    try {
      lines ??= new Map(loadedLines(root).map((l2) => [l2.hash, l2]));
      const l = lines.get(r.source.hash);
      if (!l) r.status = "retired", r.ended = { at: (/* @__PURE__ */ new Date()).toISOString(), why: sourceGoneWhy(r) };
      else if (r.id.startsWith("md_")) {
        const { within: _, ...scope2 } = r.scope;
        const now = frontPaths(root, l.file);
        r.scope = now?.length ? { ...scope2, within: now } : scope2;
      }
    } catch {
    }
  }
  return rules;
}
var cacheFile = (root) => {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  return !data || existsSync4(memoryPaths(root).dir) ? join4(memoryPaths(root).state, "curate.json") : join4(data, `curate-${createHash("sha1").update(root).digest("hex").slice(0, 16)}.json`);
};
function readCache(root) {
  try {
    return JSON.parse(readFileSync5(cacheFile(root), "utf8"));
  } catch {
    return {};
  }
}
function updateCache(root, fn) {
  const file3 = cacheFile(root);
  if (!process.env.CLAUDE_PLUGIN_DATA && !existsSync4(memoryPaths(root).dir)) return;
  try {
    mkdirSync2(dirname3(file3), { recursive: true });
    withLock(
      `${file3}.lock`,
      () => {
        const c = readCache(root);
        fn(c);
        persist(root, "curate", file3, c);
      },
      waitBudget(800, 0)
      // a cache: in a hook one try, never a wait
    );
  } catch {
  }
}
var scan = (root) => once(`scan:${root}`, () => scanFiles(root));
function scanFiles(root) {
  const files = findFiles(root);
  const key = [`v3@${plugin_default.version}`, ...files.map((f) => {
    try {
      const st = statSync3(join4(root, f));
      return `${f}:${st.mtimeMs}:${st.size}`;
    } catch {
      return `${f}:?`;
    }
  })].join("|");
  const c = readCache(root);
  if (c.key === key && c.lines) return { files, lines: c.lines };
  const ctx = contextFor(root);
  const lines = files.flatMap((f) => {
    try {
      return parseLines(readFileSync5(join4(root, f), "utf8"), f);
    } catch {
      return [];
    }
  }).filter((l) => ![l.text, l.raw, l.part].some((t) => t && containsKnown(t, ctx))).map((l) => ({ ...l, text: scrub(l.text, ctx).text, raw: scrub(l.raw, ctx).text, ...l.part ? { part: scrub(l.part, ctx).text } : {} }));
  updateCache(root, (x) => {
    x.key = key;
    x.lines = lines;
    delete x.md;
  });
  return { files, lines };
}

// src/store/store.ts
function readStore(paths) {
  if (!existsSync5(paths.rules)) return { rules: [], invalid: [], readOnly: false };
  let raw;
  let mtime2;
  try {
    raw = JSON.parse(readFileSync6(paths.rules, "utf8"));
    mtime2 = statSync4(paths.rules).mtime.toISOString();
  } catch {
    return { rules: [], invalid: [], readOnly: "rules.json is not valid JSON (a merge conflict?)" };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { rules: [], invalid: [], readOnly: "rules.json is not an object with a rules list" };
  const file3 = raw;
  if (typeof file3.version !== "number" || !Array.isArray(file3.rules))
    return { rules: [], invalid: [], readOnly: "rules.json needs a numeric version and a rules list" };
  if (file3.version > STORE_VERSION) return { rules: [], invalid: [], readOnly: `rules.json is format ${file3.version}, newer than this plugin` };
  const rules = [];
  const invalid = [];
  for (const rec of file3.rules) {
    const r = normalize(rec, mtime2);
    const problem = ruleProblem(r);
    if (problem) invalid.push({ record: rec, problem });
    else rules.push(r);
  }
  return { rules, invalid, readOnly: false };
}
function load(root) {
  const l = readStore(memoryPaths(root));
  overlayStale(root, l.rules);
  if (l.rules.some((r) => r.source)) overlaySource(root, l.rules);
  return l;
}
var writeLife2 = writeLife;
function ensureMemoryDir(paths) {
  mkdirSync3(paths.dir, { recursive: true });
  if (!existsSync5(paths.gitignore)) writeFileSync(paths.gitignore, MEMORY_GITIGNORE);
}
function mutate(root, fn) {
  const paths = memoryPaths(root);
  ensureMemoryDir(paths);
  return withLock(paths.lock, () => {
    const current = readStore(paths);
    if (current.readOnly) throw new Error(`${current.readOnly}; left untouched`);
    const { rules: next, value } = fn(structuredClone(current.rules));
    const { rules: clean3, rejected, known, redactions, written } = persist(root, "rules", paths.rules, { rules: next, before: current.rules, invalid: current.invalid.map((i) => i.record), version: STORE_VERSION, order: ordered, sort: sortRules });
    if (!written) {
      audit(root, { event: "store-refused", refused: rejected });
      return { value, rules: current.rules, rejected, known, redactions: [] };
    }
    try {
      persist(root, "rulesmd", paths.rulesmd, clean3);
    } catch {
    }
    const before = new Map(current.rules.map((r) => [r.id, JSON.stringify(r)]));
    const after = new Set(clean3.map((r) => r.id));
    audit(root, {
      event: "store-write",
      added: clean3.filter((r) => !before.has(r.id)).map((r) => r.id),
      changed: clean3.filter((r) => before.has(r.id) && before.get(r.id) !== JSON.stringify(r)).map((r) => r.id),
      removed: current.rules.filter((r) => !after.has(r.id)).map((r) => r.id),
      ...rejected.length ? { rejectedAsSecret: rejected } : {},
      ...redactions.length ? { redactions: redactions.map((x) => x.kind) } : {},
      ...current.invalid.length ? { invalidKept: current.invalid.map((i) => i.problem) } : {}
    });
    return { value, rules: clean3, rejected, known, redactions };
  }, waitBudget(2e3));
}
var ORDER = ["id", "text", "why", "who", "when", "kind", "scope", "expires", "anchors", "enforce", "status", "ended", "supersedes", "supersededBy", "probation", "backedBy", "source", "session"];
function ordered(r) {
  const out = {};
  for (const k of ORDER) if (r[k] !== void 0) out[k] = r[k];
  for (const [k, v] of Object.entries(r)) if (!(k in out)) out[k] = v;
  return out;
}
var B322 = "abcdefghijkmnpqrstuvwxyz23456789";
function newId() {
  let s = "r_";
  for (const b of randomBytes3(8)) s += B322[b & 31];
  return s;
}

// src/state/session.ts
var ALT_WINDOW = 5;
var LOCK_WAIT_MS = 800;
var MAX_AGE_MS = 14 * 24 * 3600 * 1e3;
function sessionsDir(root) {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  return data ? join5(data, "sessions") : join5(memoryPaths(root).state, "sessions");
}
var projectId = (root) => createHash2("sha1").update(root).digest("hex").slice(0, 12);
function fileFor(root, sessionId) {
  return join5(sessionsDir(root), `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "unknown"}.json`);
}
var empty = () => ({ epoch: 0, surfaced: {}, acted: {}, calls: {}, bashCalls: {}, failures: {}, noted: [], denials: {}, holds: {}, grants: {}, pending: {}, delivered: {}, injected: { chars: 0, events: 0 }, bash: [], turn: { signal: null, captured: false, broken: [] } });
function readSession(root, sessionId) {
  try {
    const s = JSON.parse(readFileSync7(fileFor(root, sessionId), "utf8"));
    return { ...empty(), ...s, turn: { ...empty().turn, ...s.turn } };
  } catch {
    return empty();
  }
}
function updateSession(root, sessionId, fn) {
  const file3 = fileFor(root, sessionId);
  if (!process.env.CLAUDE_PLUGIN_DATA) ensureMemoryDir(memoryPaths(root));
  mkdirSync4(sessionsDir(root), { recursive: true });
  return withLock(
    `${file3}.lock`,
    () => {
      const s = readSession(root, sessionId);
      s.project = projectId(root);
      const value = fn(s);
      persist(root, "session", file3, s);
      return value;
    },
    waitBudget(LOCK_WAIT_MS)
  );
}
var MAX_SESSION_CHARS = 6e3;
var overBudget = (root, sessionId) => readSession(root, sessionId).injected.chars >= MAX_SESSION_CHARS;
var CAP_NOTE = "never-say-it-twice: reminders are paused for the rest of this context (it has used its budget). Rules that forbid something still apply.";
function capNote(root, sessionId) {
  try {
    const first = updateSession(root, sessionId, (s) => !s.injected.capped && (s.injected.capped = true, true));
    return first ? CAP_NOTE : "";
  } catch {
    return "";
  }
}
function projectSessions(root, max = Infinity) {
  const dir = sessionsDir(root);
  const id = projectId(root);
  return readdirSync3(dir).filter((n) => n.endsWith(".json")).map((n) => ({ n, t: statSync5(join5(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t).map((f) => JSON.parse(readFileSync7(join5(dir, f.n), "utf8"))).filter((s) => s.project === id).slice(0, max);
}
function injectedStats(root) {
  try {
    const all = projectSessions(root, 20).map((s) => ({ chars: 0, events: 0, ...s.injected }));
    const used = all.filter((x) => x.chars > 0);
    return used.length ? { latest: all[0], avg: used.reduce((n, x) => n + x.chars, 0) / used.length } : void 0;
  } catch {
    return void 0;
  }
}
function recentBash(root) {
  try {
    return projectSessions(root, 1)[0]?.bash ?? [];
  } catch {
    return [];
  }
}
var agentKey = (agentId) => typeof agentId === "string" && agentId ? agentId : "main";
var RESHOW_AFTER_CALLS = 25;
function surfacedIn(s, agent, channel = "talk", constraints = /* @__PURE__ */ new Set()) {
  if (channel === "talk") {
    const seen = s.surfaced[agent] ?? {};
    return new Set(Object.keys(seen).filter((id) => seen[id] === s.epoch));
  }
  const acted = s.acted[agent] ?? {};
  const now = s.calls[agent] ?? 0;
  return new Set(
    Object.keys(acted).filter((id) => acted[id].epoch === s.epoch && !(constraints.has(id) && now - acted[id].call >= RESHOW_AFTER_CALLS))
  );
}
var countOp = (agent, bash2 = false, command) => (s) => {
  if (bash2) s.bashCalls[agent] = (s.bashCalls[agent] ?? 0) + 1;
  if (command) s.bash = [...s.bash, command].slice(-30);
  s.calls[agent] = (s.calls[agent] ?? 0) + 1;
};
function cleanupSessions(root) {
  const dir = sessionsDir(root);
  if (!existsSync6(dir)) return;
  const now = Date.now();
  for (const name of readdirSync3(dir)) {
    try {
      const p = join5(dir, name);
      if (now - statSync5(p).mtimeMs > MAX_AGE_MS) unlinkSync2(p);
    } catch {
    }
  }
}

// src/hooks/io.ts
var HOOK_BUDGET_MS = 1200;
var CONTEXT_CAP = 4e3;
function context(event, text3) {
  const t = scrubClip(text3, CONTEXT_CAP, projectRoot(), "\n\u2026(more omitted)");
  return { hookSpecificOutput: { hookEventName: event, additionalContext: t } };
}
async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}
var metered = /* @__PURE__ */ new WeakSet();
var markMetered = (out) => void metered.add(out);
function meter(root, payload, out) {
  const c = out.hookSpecificOutput?.additionalContext;
  if (typeof c !== "string" || !c) return;
  try {
    updateSession(root, payload.session_id ?? "unknown", (s) => {
      s.injected.chars += c.length;
      s.injected.events++;
    });
  } catch {
  }
}
async function handle(raw, handler) {
  let payload;
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return "";
  }
  const root = projectRoot(payload.cwd);
  setDeadline(Date.now() + HOOK_BUDGET_MS);
  memoOn(true);
  try {
    const raw2 = await handler(payload, root);
    const out = raw2 && scrubDeep(raw2, contextFor(root), [], true);
    if (out && !metered.has(raw2)) meter(root, payload, out);
    return out ? JSON.stringify(out) : "";
  } catch (e) {
    audit(root, { event: "hook-error", hook: payload.hook_event_name, error: scrubClip(String(e?.message ?? e), 300, root, "") });
    return "";
  } finally {
    setDeadline(Infinity);
    memoOn(false);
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

// src/enforce/mdrules.ts
import { statSync as statSync6 } from "node:fs";
import { join as join6 } from "node:path";

// src/recall/topics.ts
var STOP = new Set(
  "a an the and or but if then else when while for to of in on at by with from into onto over under about after before this that these those it its is are was were be been being do does did done don't dont doesn't not no yes we you i they he she our your my their me us them can could should would will shall may might must always never ever from now on going forward until unless only also just still please make sure remember use using used run running file files code thing things stuff something anything everything here there project repo repository folder dir directory instead because rule rules want need like keep let lets every each all any some more most less very really much many new old good bad same other".split(" ")
);
var DERIVE_STOP = new Set(
  "src lib app apps test tests spec packages package components component pages page utils util index main dist build fail failed failure error errors public assets edit add fix leave keep alone change update touch modify create delete remove write read next source code".split(" ")
);
function stem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("es") && /(?:ss|sh|ch|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}
function words(text3) {
  const out = /* @__PURE__ */ new Set();
  const spaced = text3.replace(/['’]/g, "").replace(/([a-z])([A-Z])/g, "$1 $2");
  for (const w of spaced.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []) {
    if (!STOP.has(w)) out.add(stem(w));
  }
  return out;
}
function deriveTopics(text3, paths = []) {
  const out = [];
  const add = (w) => {
    if (w.length >= 4 && !STOP.has(w) && !DERIVE_STOP.has(w) && !out.includes(w) && out.length < 6) out.push(w);
  };
  for (const p of paths) {
    for (const seg of p.split("/").reverse()) {
      if (/[*?{]/.test(seg) || !seg) continue;
      add(stem(seg.replace(/\.[a-z0-9]+$/i, "").toLowerCase()));
    }
  }
  for (const w of text3.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)) {
    if (w.length >= 4 && !/^\d+$/.test(w)) add(stem(w.replace(/-+$/, "")));
  }
  return out;
}

// src/curate/compare.ts
function words2(text3) {
  const out = /* @__PURE__ */ new Set();
  for (const w of text3.replace(/['’]/g, "").toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []) {
    let s = stem(w);
    const base = s.slice(0, -3).replace(/(.)\1$/, "$1");
    if (s.length > 5 && s.endsWith("ing") && (base.length >= 4 || STOP.has(base))) s = base;
    if (!STOP.has(s) && !STOP.has(w)) out.add(s);
  }
  return out;
}
var m = (...names) => names.map((n) => [n, new RegExp(`\\b${n}\\b`, "gi")]);
var GROUPS = [
  { tool: true, pm: true, members: m("npm", "pnpm", "yarn", "bun") },
  { tool: true, subject: true, members: m("jest", "vitest", "mocha") },
  { tool: true, members: m("pytest", "unittest") },
  { tool: true, members: m("pip", "uv", "poetry") },
  { subject: true, members: [["tabs", /\btabs\b|\bindent\w* with (?:a )?tabs?\b/gi], ["spaces", /\bspaces?\b(?! in (?:file|folder|path|name))/gi]] },
  { subject: true, members: [["single", /\bsingle[- ]quotes?\b/gi], ["double", /\bdouble[- ]quotes?\b/gi]] },
  { subject: true, members: [["semicolons", /\bsemicolons?\b|\bsemi-colons?\b/gi]] },
  { subject: true, members: [["default", /\bdefault exports?\b/gi], ["named", /\bnamed exports?\b/gi]] },
  { subject: true, members: [["class", /\bclass(?:-based)? components?\b/gi], ["function", /\bfunction(?:al)? components?\b/gi]] }
];
var NEG_LINE = /\b(never|don'?t|do not|doesn'?t|avoid|must not|should not|shouldn'?t|mustn'?t|no|not allowed|forbidden|banned?)\b/i;
var NEG_CLAUSE = /\b(not|never|don'?t|do not|doesn'?t|avoid|no|instead of|rather than|without|stop|banned?|forbid\w*)\b/i;
var POS_LINE = /\b(always|must|prefer|should|use|run|write|keep)\b/i;
var PICK = /\b(use|using|install\w*|switch\w*|moved?|migrat\w*|package manag\w*|dependenc\w*|deps|workspace|with|via|instead|prefer\w*|not|never|don'?t)\b/i;
var CHOOSE = /\b(?:use|using|used|install\w*|with|via|switch\w*|migrat\w*)\b/i;
var ONLY_NEG = /^\W*(?:and |but )?(?:not|no|instead of|rather than)\W*$/i;
var BAD = /^\s*(?:breaks?|broke|is broken|are broken|fails?|is deprecated|no longer)\b/i;
var FROM = /\b(?:switch\w*|moved?|migrat\w*) from\s*$/i;
var PM_TOPIC = /\b(install\w*|package manag\w*|dependenc\w*|deps|workspace|monorepo)\b/i;
var PUBLISH = /\b(registry|publish\w*)\b/i;
function prep(text3, why = "") {
  const w = words2(text3);
  const core2 = new Set(w);
  const alt = /* @__PURE__ */ new Map();
  const all = why ? `${text3}; ${why}` : text3;
  GROUPS.forEach((g, gi) => {
    for (const [name, re] of g.members) {
      for (const hit of all.matchAll(re)) {
        for (const x of words2(hit[0])) core2.delete(x);
        const clause = all.slice(0, hit.index).split(/[,;:()]|\.\s|\bbut\b/i).pop();
        let side = "pref";
        if (g.tool && !PICK.test(all)) side = void 0;
        else if (BAD.test(all.slice(hit.index + hit[0].length)) || FROM.test(clause)) side = "neg";
        else if (NEG_CLAUSE.test(clause)) side = !g.tool || CHOOSE.test(clause) || ONLY_NEG.test(clause) ? "neg" : void 0;
        if (!side) continue;
        const e = alt.get(gi) ?? { pref: /* @__PURE__ */ new Set(), neg: /* @__PURE__ */ new Set() };
        (side === "neg" ? e.neg : e.pref).add(name);
        alt.set(gi, e);
      }
    }
  });
  for (const e of alt.values()) for (const n of e.neg) e.pref.delete(n);
  return { w, core: core2, pol: NEG_LINE.test(text3) ? "neg" : POS_LINE.test(text3) ? "pos" : "", nums: (text3.match(/\d+/g) ?? []).join(","), pm: PM_TOPIC.test(all) && !PUBLISH.test(all), alt };
}
var count = (a, b) => [...a].filter((x) => b.has(x)).length;
var same2 = (a, b) => a.size === b.size && count(a, b) === a.size;
function compare(a, b) {
  const core2 = count(a.core, b.core);
  let agree = false;
  let differ = false;
  for (const [gi, x] of a.alt) {
    const y = b.alt.get(gi);
    if (!y) continue;
    if (same2(x.pref, y.pref) && same2(x.neg, y.neg)) {
      agree = true;
      continue;
    }
    differ = true;
    if (count(x.pref, y.neg) + count(y.pref, x.neg) > 0) return "conflict";
    const g = GROUPS[gi];
    const other = x.pref.size && y.pref.size && !count(x.pref, y.pref);
    if (other && (g.subject || g.pm && a.pm && b.pm || core2 > 0 || !a.core.size || !b.core.size)) return "conflict";
  }
  if (!agree && a.pol && b.pol && a.pol !== b.pol && (core2 >= 3 || core2 >= 2 && same2(a.core, b.core))) return "conflict";
  if (!differ && a.pol === b.pol && a.nums === b.nums) {
    const shared = count(a.w, b.w);
    const small = a.core.size <= b.core.size ? a.core : b.core;
    const [lo, hi] = a.w.size <= b.w.size ? [a.w, b.w] : [b.w, a.w];
    if (agree && small.size === 0 && lo.size >= 2 && count(lo, hi) === lo.size) return "duplicate";
    if (small.size >= 3 && count(a.core, b.core) === small.size || shared >= 2 && shared / (a.w.size + b.w.size - shared) >= 0.75) return "duplicate";
  }
  return void 0;
}

// src/recall/glob.ts
var cache3 = /* @__PURE__ */ new Map();
function normPath(p) {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
}
function globToRegExp(glob) {
  const raw = glob.trim();
  const hit = cache3.get(raw);
  if (hit) return hit;
  let g = normPath(raw);
  const anchored = /^\.?\//.test(raw) || g.replace(/\/+$/, "").includes("/");
  const head = anchored ? "^" : "^(?:.*/)?";
  let tail = "";
  let body = "";
  if (g.endsWith("/**")) {
    g = g.slice(0, -3);
    tail = "(?:/.*)?";
  } else if (!/[*?{]/.test(g)) {
    g = g.replace(/\/+$/, "");
    tail = "(?:/.*)?";
  } else if (g.endsWith("/")) tail = ".*";
  if (!/[*?{]/.test(g)) body = g.replace(/[.+^$()|[\]\\]/g, "\\$&");
  else {
    for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === "*") {
        if (g[i + 1] === "*") {
          const slashAfter = g[i + 2] === "/";
          body += slashAfter ? "(?:.*/)?" : ".*";
          i += slashAfter ? 2 : 1;
        } else body += "[^/]*";
      } else if (c === "?") body += "[^/]";
      else if (c === "{") {
        const end = g.indexOf("}", i);
        if (end < 0) body += "\\{";
        else {
          body += `(?:${g.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\*?]/g, "\\$&")).join("|")})`;
          i = end;
        }
      } else if (".+^$()|[]\\".includes(c)) body += `\\${c}`;
      else body += c;
    }
  }
  const out = new RegExp(`${head}${body}${tail}$`);
  cache3.set(raw, out);
  return out;
}
function matchesGlob(path, glob) {
  return globToRegExp(glob).test(normPath(path));
}
function matchesAny(path, globs) {
  return !!globs?.some((g) => matchesGlob(path, g));
}
function fixedDir(g) {
  const i = g.search(/[*?{[]/);
  const fixed = i < 0 ? g : g.slice(0, i);
  return i < 0 ? fixed.replace(/\/+$/, "") : fixed.slice(0, Math.max(0, fixed.lastIndexOf("/"))).replace(/\/+$/, "");
}
function tokenMatchesAny(token, globs) {
  if (!globs?.length) return false;
  const t = normPath(token);
  if (!/[*?{[]/.test(t)) return matchesAny(t, globs);
  const dir = fixedDir(t);
  if (!dir) return false;
  return globs.some((g) => {
    if (matchesGlob(dir, g)) return true;
    const rule = fixedDir(normPath(g));
    return rule === dir || rule.startsWith(dir + "/");
  });
}
function pathsIn(text3) {
  const out = /* @__PURE__ */ new Set();
  for (const word of text3.split(/[\s|<>&;()"'`=,]+/)) {
    const w = word.replace(/[:.!?]+$/, "");
    if (!w || /^[a-z]\.[a-z]$/i.test(w)) continue;
    const pathy = /^[\w@.~*?{}[\]+-]*\/[\w@.~*?{}[\]/+-]*$/.test(w) && /[\w*?]/.test(w);
    const file3 = /^[\w@.*?{}-]*[\w*?}-]\.[a-z]{1,5}$/i.test(w);
    if (pathy || file3) out.add(normPath(w));
  }
  return [...out];
}

// src/enforce/match.ts
import { posix } from "node:path";

// src/enforce/actions.ts
var ENFORCEABLE = [
  { action: "run", tools: ["Bash"], matcher: "commands", how: "a command whose start matches a regex" },
  { action: "write", tools: ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"], matcher: "paths", how: "an edit, or a Bash rm/mv/cp/redirect/sed -i onto a matching path" },
  { action: "commit", tools: ["Bash"], matcher: "paths (tools: [])", how: "git add / git commit of a matching path" },
  { action: "read", tools: ["Read"], matcher: "paths", how: "reading a matching file" }
];
var ENFORCE_TOOLS = [...new Set(ENFORCEABLE.flatMap((a) => a.tools))];
var EDIT_TOOLS = ENFORCEABLE[1].tools.filter((t) => t !== "Bash");
var isEnforceable = (tool2) => ENFORCE_TOOLS.some((t) => t.toLowerCase() === tool2.toLowerCase());
var notEnforceable = (tools) => (tools ?? []).filter((t) => !isEnforceable(t));
var renderTable = () => ["| Action | Tools | Matched by | What counts |", "|---|---|---|---|", ...ENFORCEABLE.map((a) => `| ${a.action} | ${a.tools.map((t) => `\`${t}\``).join(", ")} | ${a.matcher} | ${a.how} |`)].join("\n");

// src/enforce/match.ts
var FORBID = /\b(?:not(?!\s+(?:every|all|always|only|just|necessarily|each)\b)|never|avoid|instead of|stop using|don'?t|do not)\b/gi;
var CLAUSE = /^(?:`[^`]*`|(?! [-–—] |[—–]|: |\()[^.;,\n`]|\.(?=\S))*/;
var regex = (p) => safeRegex(p) ?? /(?!)/;
var inverted = (clause) => /^\s*(?:ever\s+)?(?:forget|skip|miss|omit)\b/i.test(clause) || /\b(?:without|outside|other than|unless|except)\b/i.test(clause);
function forbiddenCommands(text3, commands, trusted = false) {
  return commands.filter((p) => {
    const re = trusted ? new RegExp(p) : regex(p);
    return [...text3.matchAll(FORBID)].some((m2) => {
      const from = m2.index + m2[0].length;
      const clause = CLAUSE.exec(text3.slice(from))[0];
      return !inverted(clause) && re.test(clause.trim()) && !re.test(text3.slice(0, from) + text3.slice(from + clause.length));
    });
  });
}
function forbiddenPaths(text3) {
  const out = [];
  let vcs = true;
  for (const m2 of text3.matchAll(FORBID)) {
    const clause = CLAUSE.exec(text3.slice(m2.index + m2[0].length))[0];
    if (inverted(clause)) continue;
    const verb = /\b(edit|touch|modify|change|write|delete|remove|add|commit(?: to)?)\s+(?:(?:the|any|anything|files?|in|inside|under|within|to|of|this|that)\s+){0,3}(?=`[^`\s]+`|[\w@.~-]+\/|[\w-]+\.[a-z0-9]{1,5}\b)/i.exec(clause);
    if (!verb) continue;
    if (!/^(?:add|commit)/i.test(verb[1])) vcs = false;
    const named = clause.slice(verb.index + verb[0].length);
    for (const tm of named.matchAll(/`[^`\s]+`|[\w@.~-]+\/[\w@.~\-/*]*|[\w-]+\.[a-z0-9]{1,5}\b/g)) {
      const rest = named.slice(tm.index + tm[0].length);
      if (/^\s*(?:that|which|with|using)\b/i.test(rest) || /\b(?:manually|by hand)\b/i.test(rest) && !/^\s*(?:manually|by hand)\b/i.test(rest)) continue;
      const p = tm[0].replace(/`/g, "");
      if (!p.includes("/") && !/\.\w{1,5}$/.test(p)) continue;
      if (/[*?{]/.test(p)) out.push(p);
      else if (p.endsWith("/")) out.push(p.slice(0, -1), p + "**");
      else if (!/\.\w{1,5}$/.test(p)) out.push(p, p + "/**");
      else out.push(p);
    }
  }
  return { paths: out, vcs: vcs && out.length > 0 };
}
var FORCE = String.raw`\b(?:never|don'?t|do not|no)\b.{0,20}\bforce[- ]?push`;
var FLAG = String.raw`(?<=\s)(?:-f|--force|--force-with-lease)(?:[^\w-]|$)`;
var BRANCH = String.raw`(?<=\s)(?:\S*:)?(?:main|master)(?:\s|$)`;
var FORCE_MAIN = [`git\\s+push\\b.*${FLAG}.*${BRANCH}`, `git\\s+push\\b.*${BRANCH}.*${FLAG}`];
var TEMPLATES = [
  { test: /\b(?:never|don'?t|do not)\b.{0,30}(?<!\bforce[- ]?)\bpush\b.{0,30}\b(?:to|into|on)\s+(?:main|master)\b/i, commands: ["git\\s+push(?:\\s+\\S+)*\\s+(?:origin\\s+)?(?:main|master)(?:\\s|$)", "git\\s+push(?:\\s+\\S+)*\\s+\\S*:(?:main|master)(?:\\s|$)"] },
  // force push to main: one form needing both; no main named: any force push, unless a qualifier ("shared", "protected") says which branches
  { test: new RegExp(`${FORCE}.{0,30}\\b(?:main|master)\\b`, "i"), commands: FORCE_MAIN },
  { test: new RegExp(`^(?!.*\\b(?:main|master|shared|protected|others?)\\b).*${FORCE}`, "i"), commands: ["git\\s+push\\b.*\\s(?:-f|--force|--force-with-lease)(?:[^\\w-]|$)"] },
  { test: /\b(?:never|don'?t|do not|no)\s+(?:use\s+|run\s+)?sudo\b(?!\s+(?:needed|required|for|with))/i, commands: ["(?<![\\w-])sudo(?:[^\\w-]|$)"] },
  { test: /\b(?:never|don'?t|do not)\b.{0,20}\bcommit\b.{0,20}\.env\b/i, paths: [".env", ".env.{local,production,development,test,staging,prod,dev}", ".env.*.local"] }
];
var templates = (text3) => TEMPLATES.filter((x) => {
  const m2 = x.test.exec(text3);
  return m2 && !inverted(CLAUSE.exec(text3.slice(m2.index + m2[0].length))[0]);
});
var matchOf = (r) => once(r, () => deriveMatch(r));
function deriveMatch(r) {
  const e = r.enforce?.match;
  if (e) {
    if (e.tools?.length && !e.tools.some(isEnforceable)) return void 0;
    const tools = e.tools?.filter(isEnforceable) ?? (e.paths ? EDIT_TOOLS : void 0);
    return { ...e, ...tools ? { tools } : {} };
  }
  const s = r.scope;
  const t = r.kind === "constraint" ? templates(r.text) : [];
  const f = r.kind === "constraint" ? t.length ? { paths: t.flatMap((x) => x.paths ?? []), vcs: true } : forbiddenPaths(r.text) : void 0;
  if (f?.paths.length) return { tools: f.vcs ? [] : EDIT_TOOLS, paths: f.paths };
  if (t.some((x) => x.commands)) return { commands: t.flatMap((x) => x.commands ?? []) };
  const commands = r.kind === "lesson" ? s.commands : s.commands && forbiddenCommands(r.text, s.commands);
  return commands?.length ? { commands } : void 0;
}
var parsed = /* @__PURE__ */ new Map();
function segments(cmd2) {
  let s = parsed.get(cmd2);
  if (!s) {
    s = parse(cmd2);
    if (parsed.size >= 8) parsed.delete(parsed.keys().next().value);
    parsed.set(cmd2, s);
  }
  return s;
}
function parse(cmd2) {
  const segs = [];
  let words3 = [];
  let writes = [];
  let cur = "";
  let has = false;
  let quoted = false;
  let next;
  const heredocs = [];
  const word = () => {
    if (!has) return;
    const w = { s: cur, q: quoted };
    cur = "";
    has = quoted = false;
    if (next === "write") {
      if (!w.s.startsWith("&")) writes.push(w.s);
    } else if (next === "delim") heredocs.push(w.s);
    else if (!next) words3.push(w);
    next = void 0;
  };
  const seg = () => {
    word();
    next = void 0;
    if (words3.length || writes.length) segs.push({ words: words3, writes });
    words3 = [];
    writes = [];
  };
  for (let i = 0; i < cmd2.length; i++) {
    const c = cmd2[i];
    if (c === "\\") {
      if (cmd2[i + 1] !== "\n") {
        cur += cmd2[i + 1] ?? "";
        has = true;
      }
      i++;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < cmd2.length && cmd2[j] !== c) j += c === '"' && cmd2[j] === "\\" ? 2 : 1;
      cur += cmd2.slice(i + 1, j);
      has = quoted = true;
      i = j;
    } else if (c === "\n") {
      seg();
      for (const d of heredocs.splice(0)) {
        for (; ; ) {
          const e = cmd2.indexOf("\n", i + 1);
          const line = cmd2.slice(i + 1, e < 0 ? cmd2.length : e);
          i = e < 0 ? cmd2.length : e;
          if (e < 0 || line.trim() === d) break;
        }
      }
    } else if (/\s/.test(c)) word();
    else if (c === "#" && !has) {
      while (i + 1 < cmd2.length && cmd2[i + 1] !== "\n") i++;
    } else if (c === ";" || c === "(" || c === ")" || c === "`") seg();
    else if (c === "&" && cmd2[i + 1] !== ">") {
      if (cmd2[i + 1] === "&") i++;
      seg();
    } else if (c === "|") {
      if (cmd2[i + 1] === "|") i++;
      seg();
    } else if (c === "$" && cmd2[i + 1] === "(") {
      seg();
      i++;
    } else if (c === ">" || c === "<" || c === "&") {
      if (has && !quoted && /^\d+$/.test(cur)) has = false;
      word();
      if (c === "<" && cmd2[i + 1] === "<") {
        const here = cmd2[i + 2] !== "<";
        i += here ? 1 : 2;
        if (here && cmd2[i + 1] === "-") i++;
        next = here ? "delim" : "drop";
      } else if (c === "<") next = "drop";
      else {
        while (cmd2[i + 1] === ">" || cmd2[i + 1] === "|") i++;
        if (cmd2[i + 1] === "&") i++;
        else next = "write";
      }
    } else {
      cur += c;
      has = true;
    }
  }
  seg();
  return segs;
}
var WRAPPER = /^(?:\w+=.*|env|sudo|time|nohup|exec|command|npx|bunx|pnpx|xargs|nice|then|do|else|!|bash|sh|zsh|node|python3?|ruby|perl|deno|bun)$/;
function commandStarts(words3) {
  const out = [0];
  for (let i = 0; i < words3.length && !words3[i].q && (WRAPPER.test(words3[i].s) || words3[i].s.startsWith("-")); i++) out.push(i + 1);
  return out;
}
var text = (words3) => words3.map((w) => w.q ? '""' : w.s).join(" ");
function writeTargets(seg, vcs) {
  const i = commandStarts(seg.words).at(-1);
  const name = seg.words[i]?.s.replace(/^.*\//, "");
  const args = seg.words.slice(i + 1).map((w) => w.s);
  const files = args.filter((a, k) => !a.startsWith("-") && !(args[0] === "commit" && /^(?:-\w*[mF]|--message|--file)$/.test(args[k - 1] ?? "")));
  const sub = files[0];
  let out = [];
  if (name && /^(rm|rmdir|truncate|shred|tee|mv)$/.test(name)) out = files;
  else if (name === "cp") out = files.slice(-1);
  else if ((name === "sed" || name === "perl") && args.some((a) => /^-\w*i|^--in-place/.test(a))) out = files;
  else if (name === "git" && sub === "checkout") out = args.includes("--") ? args.slice(args.indexOf("--") + 1) : [];
  else if (name === "git" && (sub === "add" || sub === "commit")) out = vcs ? files.slice(1) : [];
  else if (name === "git" && (sub === "restore" || sub === "rm" || sub === "clean")) out = files.slice(1);
  return [...out, ...seg.writes];
}
var commandWrites = (command) => segments(command).flatMap((s) => writeTargets(s, false));
function projectPath(t, root) {
  const p = t.replace(/^\$\{?(?:PWD|CLAUDE_PROJECT_DIR)\}?\//, "");
  return p.startsWith("/") ? root ? relativeTo(root, p) : void 0 : normPath(p);
}
var starts = (re, s) => commandStarts(s.words).some((i) => {
  const w = s.words.slice(i);
  const bare = w[0] && !w[0].q ? [{ ...w[0], s: w[0].s.replace(/^.*\//, "") }, ...w.slice(1)] : w;
  return [w, bare].some((x) => re.exec(text(x).slice(0, MAX_SUBJECT))?.index === 0);
});
var unchecked = (command) => segments(command).some((s) => text(s.words).length > MAX_SUBJECT);
function inWithin(r, a) {
  const within = r.scope.within;
  if (!within?.length) return true;
  if (a.tool !== "Bash") return !!a.path && tokenMatchesAny(normPath(a.path), within);
  const forms = (matchOf(r)?.commands ?? r.scope.commands)?.map(regex);
  let cwd = a.cwd ?? "";
  const at2 = (t) => /^(?:\/|\$\{?(?:PWD|CLAUDE_PROJECT_DIR)\}?\/)/.test(t) ? projectPath(t, a.root) : posix.normalize(posix.join(cwd, normPath(t))).replace(/^\.$/, "");
  return segments(a.command ?? "").some((s) => {
    const dir = s.words[0] && !s.words[0].q && /^(?:cd|pushd)$/.test(s.words[0].s) ? s.words[1]?.s : void 0;
    if (dir && !/^[-~$]/.test(dir)) cwd = at2(dir) ?? "../outside";
    if (forms?.length && !forms.some((re) => starts(re, s))) return false;
    return [cwd, ...[...s.words.map((w) => w.s), ...s.writes].map(at2)].some((p) => !!p && tokenMatchesAny(p, within));
  });
}
function hits(r, a) {
  const m2 = matchOf(r);
  if (!m2 || !inWithin(r, a)) return false;
  if (a.tool === "Bash") {
    const segs = segments(a.command ?? "");
    if (m2.commands?.some((p) => {
      const re = regex(p);
      return segs.some((s) => starts(re, s));
    })) return true;
    const writes = !m2.tools?.length || m2.tools.some((t) => t === "Bash" || EDIT_TOOLS.includes(t));
    return !!m2.paths && writes && segs.some((s) => writeTargets(s, m2.tools?.length === 0).some((t) => {
      const p = projectPath(t, a.root);
      return !!p && tokenMatchesAny(p, m2.paths);
    }));
  }
  if (!m2.tools && !m2.paths) return false;
  if (m2.tools && !m2.tools.some((t) => t.toLowerCase() === a.tool.toLowerCase())) return false;
  return m2.paths ? !!a.path && tokenMatchesAny(normPath(a.path), m2.paths) : true;
}

// src/enforce/mdrules.ts
var PROGRAMS = "npm yarn pnpm bun npx pip pip3 pipenv poetry uv conda jest vitest mocha pytest docker podman docker-compose make cargo go gradle mvn".split(" ").filter((w) => w !== "go" && w !== "make");
var KNOWN = /* @__PURE__ */ new Set([...PROGRAMS, ..."git make go rm sudo kubectl terraform helm node python python3 ruby deno bash sh".split(" ")]);
var isCommand = (t) => KNOWN.has(t.split(/\s/)[0]) || /^\.{0,2}\//.test(t) || /\s/.test(t) || /^[\w-]+\.(?:sh|bash)$/.test(t);
var esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var bound = (e) => e.endsWith("/") ? e + "(?:[\\s`]|$)" : /\w$/.test(e) ? e + "(?:[^\\w-]|$)" : e;
var STOP2 = new Set("with for in on to when unless because and or but use we it this that the a an".split(" "));
function programForms(text3) {
  const out = /* @__PURE__ */ new Set();
  for (const m2 of text3.matchAll(FORBID)) {
    const clause = CLAUSE.exec(text3.slice(m2.index + m2[0].length))[0];
    for (const w of PROGRAMS) {
      const at2 = new RegExp(`(?<![\\w-])${esc(w)}(?![\\w-])((?:\\s+[a-z][\\w:-]*)*)`).exec(clause);
      if (!at2) continue;
      const rest = [];
      const plain2 = at2[1].trim().split(/\s+/).filter(Boolean);
      for (const x of plain2) if (!STOP2.has(x) && rest.length < 3) rest.push(x);
      else break;
      if (rest.length === plain2.length && /^\s+-/.test(clause.slice(at2.index + at2[0].length))) continue;
      out.add(`(?<![\\w-])${[w, ...rest].map(esc).join("\\s+")}(?:[^\\w-]|$)`);
    }
  }
  return [...out];
}
function recommended(text3) {
  let rest = text3;
  for (const m2 of [...text3.matchAll(FORBID)].reverse()) rest = rest.slice(0, m2.index + m2[0].length) + rest.slice(m2.index + m2[0].length + CLAUSE.exec(text3.slice(m2.index + m2[0].length))[0].length);
  return [...rest.matchAll(/\b(?:use|run|prefer|with|via)\s+`?([\w.-]+)/gi)].map((m2) => m2[1]);
}
function forbidden(text3) {
  const t = templates(text3);
  if (t.length) {
    const paths2 = t.flatMap((x) => x.paths ?? []);
    return { commands: t.flatMap((x) => x.commands ?? []), paths: paths2, vcs: paths2.length > 0, tpl: true };
  }
  const ticked = [...text3.matchAll(/`([^`]+)`/g)].filter((m2) => isCommand(m2[1])).map((m2) => bound(esc(m2[1])));
  const candidates = [...programForms(text3), ...ticked];
  const { paths, vcs } = forbiddenPaths(text3);
  const found2 = paths.length ? [] : forbiddenCommands(text3, candidates, true);
  const commands = found2.filter((c) => ticked.includes(c) || !found2.some((t2) => ticked.includes(t2) && new RegExp(c).test(t2)));
  const use = recommended(text3);
  return { commands: commands.filter((c) => !use.some((w) => c === `(?<![\\w-])${esc(w)}(?:[^\\w-]|$)` || c === bound(esc(w)))), paths, vcs };
}
function derive(root) {
  const rules = [];
  const ctx = contextFor(root);
  for (const l of scan(root).lines) {
    if (!appliesHere(root, l.file) || scrub(l.file, ctx).text !== l.file) continue;
    const text3 = l.part ?? l.text;
    const { commands, paths, vcs, tpl } = forbidden(text3);
    if (!commands.length && !paths.length) continue;
    let when = (/* @__PURE__ */ new Date(0)).toISOString();
    try {
      when = statSync6(join6(root, l.file)).mtime.toISOString();
    } catch {
    }
    const front = frontPaths(root, l.file);
    const only = front?.length ? front : void 0;
    rules.push({
      id: "md_" + lineHash(text3).slice(0, 8),
      // from the words only: a move keeps the id and its count
      text: text3,
      why: `written in ${l.file}:${l.line}`,
      who: "user",
      when,
      kind: "constraint",
      scope: { ...commands.length ? { commands } : { paths }, ...only ? { within: only } : {} },
      // explicit where the generic reading of the text would not find the form again (a template) or Edit must stay free (commit/add)
      ...commands.length && tpl ? { enforce: { mode: "remind", match: { commands }, derived: true } } : !commands.length && vcs ? { enforce: { mode: "remind", match: { paths, tools: [] }, derived: true } } : {},
      source: { file: l.file, line: l.line, hash: lineHash(text3) },
      status: "active"
    });
  }
  return rules;
}
function mdRules(root, rules) {
  try {
    scan(root);
    let md = readCache(root).md;
    if (!md) {
      md = derive(root);
      updateCache(root, (c) => {
        c.md = md;
      });
    }
    const stored = rules.filter((r) => !(r.source && r.ended?.why === sourceGoneWhy(r))).map((r) => ({ id: r.id, status: r.status, p: prep(r.text) }));
    return md.filter((v) => {
      const p = prep(v.text);
      return !stored.some((r) => r.id === v.id || r.status === "active" && compare(p, r.p) === "duplicate");
    });
  } catch {
    return [];
  }
}

// src/hooks/session-start.ts
import { existsSync as existsSync12 } from "node:fs";

// src/enforce/proof.ts
import { spawnSync } from "node:child_process";
import { createHash as createHash3 } from "node:crypto";
import { existsSync as existsSync8, mkdtempSync, readFileSync as readFileSync10, rmSync, statSync as statSync7 } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirname4, join as join9, resolve as resolve2 } from "node:path";

// src/state/stats.ts
import { mkdirSync as mkdirSync5, readFileSync as readFileSync8 } from "node:fs";
import { join as join7 } from "node:path";
var violationCount = (s) => s?.violations?.length ?? 0;
var file2 = (root) => join7(memoryPaths(root).state, "stats.json");
function readStats(root) {
  try {
    const st = JSON.parse(readFileSync8(file2(root), "utf8"));
    for (const x of Object.values(st)) delete x.saves, delete x.savesTotal;
    return st;
  } catch {
    return {};
  }
}
function updateStats(root, fn) {
  const f = file2(root);
  ensureMemoryDir(memoryPaths(root));
  mkdirSync5(memoryPaths(root).state, { recursive: true });
  withLock(
    `${f}.lock`,
    () => {
      const s = readStats(root);
      fn(s);
      persist(root, "stats", f, s);
    },
    waitBudget(800)
    // under the hook budget
  );
}
function countSurfaced(root, ids) {
  if (!ids.length) return;
  const at2 = (/* @__PURE__ */ new Date()).toISOString();
  updateStats(root, (s) => {
    for (const id of ids) {
      const r = s[id] ??= { surfaced: 0 };
      r.surfaced++;
      r.lastSurfaced = at2;
    }
  });
}

// src/enforce/checks.ts
import { existsSync as existsSync7, readFileSync as readFileSync9 } from "node:fs";
import { join as join8 } from "node:path";
var PMS = ["npm", "yarn", "pnpm", "bun"];
var bash = (r, command) => hits(r, { tool: "Bash", command });
function pmChoice(r) {
  const banned = PMS.filter((p) => bash(r, `${p} install`));
  return { banned, use: recommended(r.text).find((w) => PMS.includes(w) && !banned.includes(w)) };
}
var safeId = (r) => /^[\w-]+$/.test(r.id);
var preinstallScript = (use, id) => `node -e "if(!/^${use}\\//.test(process.env.npm_config_user_agent||'')){console.error('Use ${use} in this project (never-say-it-twice rule ${id})');process.exit(1)}"`;
function packageManager(root, r) {
  const { banned, use } = pmChoice(r);
  if (!banned.length || !use || !safeId(r)) return [];
  const file3 = "package.json";
  const manual = (explain) => [{ file: file3, kind: "manual", explain }];
  if (!existsSync7(join8(root, file3))) return manual(`There is no package.json, so there is nowhere to put a preinstall check for ${use}.`);
  const src = readFileSync9(join8(root, file3), "utf8");
  const script = preinstallScript(use, r.id);
  if (/"preinstall"\s*:/.test(src)) return manual(`package.json already has a preinstall script. Add this check to it by hand: ${script}`);
  let isPrivate = false;
  try {
    isPrivate = JSON.parse(src).private === true;
  } catch {
    return manual("package.json is not valid JSON, so it was left alone.");
  }
  if (!isPrivate) return manual(`This package is not marked "private": true, so a preinstall check would also run for the people who install it from npm. Nothing was added. If this project is never published, add "private": true first, or add scripts.preinstall by hand: ${script}`);
  const at2 = /"scripts"\s*:\s*\{/.exec(src);
  if (!at2 || src.split(at2[0]).length !== 2) return manual(`package.json has no single "scripts" block to extend. Add scripts.preinstall by hand: ${script}`);
  const indent = /\n([ \t]+)"/.exec(src)?.[1] ?? "  ";
  const last = /^\s*\}/.test(src.slice(at2.index + at2[0].length));
  return [{ file: file3, kind: "edit", old_string: at2[0], new_string: `${at2[0]}
${indent}${indent}"preinstall": ${JSON.stringify(script)}${last ? "" : ","}`, explain: `makes an install with anything but ${use} fail, for people and CI too` }];
}
var pushKinds = (r) => ({
  main: bash(r, "git push origin main") && !bash(r, "git push origin feature-x"),
  forceAny: bash(r, "git push --force origin feature-x"),
  forceMain: !bash(r, "git push --force origin feature-x") && bash(r, "git push --force origin main")
});
function hasOwnHooks(root) {
  if (existsSync7(join8(root, ".husky"))) return ".husky/ (husky)";
  try {
    if (/hooksPath/i.test(readFileSync9(join8(root, ".git", "config"), "utf8"))) return "core.hooksPath (a hooks folder is already set)";
  } catch {
  }
  if (existsSync7(join8(root, ".git", "hooks", "pre-push"))) return ".git/hooks/pre-push";
  return void 0;
}
var pushGroup = (r, all) => {
  const mine = pushKinds(r);
  if (!safeId(r) || !mine.main && !mine.forceAny && !mine.forceMain) return [];
  return all.filter((x) => x.id === r.id || x.status === "active" && safeId(x) && Object.values(pushKinds(x)).some(Boolean));
};
function hookText(group) {
  const kinds = group.map(pushKinds);
  const main = kinds.some((k) => k.main);
  const forceAny = kinds.some((k) => k.forceAny);
  const forceMain = !forceAny && kinds.some((k) => k.forceMain);
  const ids = group.map((x) => x.id).join(", ");
  const say = (m2) => `echo "${m2} (never-say-it-twice rule ${ids})" >&2; exit 1`;
  const body = [
    "zero=0000000000000000000000000000000000000000",
    "while read local_ref local_sha remote_ref remote_sha; do",
    '  case "$remote_ref" in refs/heads/main|refs/heads/master) main=1 ;; *) main=0 ;; esac',
    ...main ? [`  [ "$main" = 1 ] && { ${say("Do not push to main")}; }`] : [],
    // a push to main is already refused above, so a force-to-main check would never run
    ...forceAny || forceMain && !main ? [`  ${forceMain ? '[ "$main" = 1 ] && ' : ""}[ "$remote_sha" != "$zero" ] && [ "$local_sha" != "$zero" ] && { git merge-base --is-ancestor "$remote_sha" "$local_sha" 2>/dev/null; [ $? = 1 ]; } && { ${say(`Do not force push${forceMain ? " to main" : ""}`)}; }`] : [],
    "done"
  ];
  const content = ["#!/bin/sh", `# never-say-it-twice rules ${ids}: ${group.map((x) => x.text.replace(/\s+/g, " ")).join(" | ")}`, ...body, "exit 0", ""].join("\n");
  return { body, content };
}
function pushHook(root, r, all) {
  const group = pushGroup(r, all);
  if (!group.length) return [];
  const ids = group.map((x) => x.id).join(", ");
  const { body, content } = hookText(group);
  const file3 = ".githooks/pre-push";
  const own = hasOwnHooks(root) ?? (existsSync7(join8(root, file3)) ? `${file3}` : void 0);
  if (own) return [{ file: file3, kind: "manual", explain: `This project already has its own git hooks (${own}), so nothing is written over them. Add this check to your pre-push hook by hand (it reads the push list from stdin):
${body.join("\n")}` }];
  return [{ file: file3, kind: "create", content, explain: `refuses the push before it leaves the machine${group.length > 1 ? `; one hook for ${group.length} rules (${ids}): set backed_by on each` : ""}`, run: "chmod +x .githooks/pre-push && git config core.hooksPath .githooks" }];
}
var commitStyle = (r) => matchOf(r)?.tools?.length === 0 || /\b(commit|stage|git add)\b/i.test(r.text) && !/\b(edit|modify|change|touch|write|delete)\b/i.test(r.text);
var ENV_LINES = [".env", ".env.local", ".env.*.local"];
function envIgnore(root, r) {
  if (!commitStyle(r) || !matchOf(r)?.paths?.some((p) => p === ".env" || p.startsWith(".env."))) return [];
  const add = ENV_LINES.join("\n");
  const file3 = ".gitignore";
  const explain = "keeps env files (with secrets) out of every commit, for everyone; .env.example stays committable";
  const src = existsSync7(join8(root, file3)) ? readFileSync9(join8(root, file3), "utf8") : void 0;
  if (src === void 0 || !src.trim()) return [{ file: file3, kind: "create", content: add + "\n", explain }];
  if (src.split("\n").some((l) => /^\/?\.env\*?$/.test(l.trim()))) return [{ file: file3, kind: "manual", explain: ".gitignore already ignores .env: nothing to add." }];
  const last = src.trimEnd().split("\n").pop();
  if (src.split(last).length !== 2) return [{ file: file3, kind: "manual", explain: `Add these lines to the end of .gitignore:
${add}` }];
  return [{ file: file3, kind: "edit", old_string: last, new_string: `${last}
${add}`, explain }];
}
function proposals(root, r, all) {
  const rules = all ?? ((store) => [...store.rules, ...mdRules(root, store.rules)])(load(root));
  return [...packageManager(root, r), ...pushHook(root, r, rules), ...envIgnore(root, r)];
}
var usable = (ps) => ps.filter((p) => p.kind !== "manual");

// src/enforce/proof.ts
var sha = (t) => createHash3("sha1").update(t).digest("hex");
var ZERO = "0".repeat(40);
var FAKE = "1".repeat(40);
var STEP_MS = 1e3;
var PROOF_BUDGET_MS = 2e3;
var OutOfTime = class extends Error {
};
var no = (reason) => ({ proven: false, reason });
function runner(root, deadline2) {
  return (cmd2, args, o = {}) => {
    const left = deadline2 - Date.now();
    if (left < 50) throw new OutOfTime();
    const opts = { cwd: root, input: o.input, env: { ...process.env, ...o.env }, timeout: Math.min(STEP_MS, left), encoding: "utf8", shell: false, detached: true };
    const out = spawnSync(cmd2, args, opts);
    if (out.pid) try {
      process.kill(-out.pid, "SIGKILL");
    } catch {
    }
    return out;
  };
}
var mtime = (root, f) => {
  try {
    const st = statSync7(join9(root, f));
    return `${st.mtimeMs}/${st.mode}`;
  } catch {
    return 0;
  }
};
var keyOf = (root, file3) => [file3, ".git/config", "package.json", ".gitignore"].map((f) => mtime(root, f)).join(":");
function expectedText(r, all) {
  const file3 = r.backedBy;
  if (/(^|\/)pre-push$/.test(file3)) return ((g) => g.length ? hookText(g).content : void 0)(pushGroup(r, all));
  if (file3 === "package.json") return ((c) => c.use && c.banned.length && safeId(r) ? preinstallScript(c.use, r.id) : void 0)(pmChoice(r));
  if (file3 === ".gitignore") return ENV_LINES.join("\n");
}
function prePush(root, r, file3, want, run) {
  const dir = dirname4(file3);
  const path = run("git", ["config", "--get", "core.hooksPath"]).stdout?.trim();
  if (!(path ? resolve2(root, path) === resolve2(root, dir) : dir === ".git/hooks")) return no(`not installed: run git config core.hooksPath ${dir}`);
  if (!(statSync7(join9(root, file3)).mode & 73)) return no(`not installed: run chmod +x ${file3}`);
  if (readFileSync10(join9(root, file3), "utf8") !== want) return no("the file differs from what propose_check generates for these rules: not run");
  const k = pushKinds(r);
  if (!k.main && !k.forceAny && !k.forceMain) return no("no test known for this rule");
  let head = FAKE;
  let orphan = FAKE;
  let env = {};
  let scratch;
  try {
    if (!k.main) {
      head = run("git", ["rev-parse", "HEAD"]).stdout?.trim() ?? "";
      const objects = resolve2(root, run("git", ["rev-parse", "--git-path", "objects"]).stdout?.trim() || ".git/objects");
      scratch = mkdtempSync(join9(tmpdir(), "nsit-objects-"));
      env = { GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
      orphan = run("git", ["-c", "commit.gpgsign=false", "commit-tree", "HEAD^{tree}", "-m", "nsit check"], { env: { ...env, GIT_AUTHOR_NAME: "nsit", GIT_AUTHOR_EMAIL: "nsit@localhost", GIT_COMMITTER_NAME: "nsit", GIT_COMMITTER_EMAIL: "nsit@localhost" } }).stdout?.trim() ?? "";
      if (!/^[0-9a-f]{40}$/.test(head) || !/^[0-9a-f]{40}$/.test(orphan)) return no("not tested: no commit to test a force push with");
    }
    const cases = k.main ? [{ ref: "refs/heads/main", local: FAKE, remote: ZERO, block: true }, { ref: "refs/heads/feature-x", local: FAKE, remote: ZERO, block: false }] : [{ ref: k.forceAny ? "refs/heads/feature-x" : "refs/heads/main", local: orphan, remote: head, block: true }, { ref: "refs/heads/feature-x", local: k.forceAny ? head : orphan, remote: head, block: false }];
    for (const c of cases) {
      const out = run(join9(root, file3), ["origin", "none"], { input: `refs/heads/work ${c.local} ${c.ref} ${c.remote}
`, env });
      if (out.status === null || out.error) return no("not tested: the hook did not finish");
      if (out.status !== 0 !== c.block) return no(`failed its test: it ${c.block ? "let a forbidden push" : "stopped an allowed push"} (${c.ref})`);
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  return { proven: true };
}
function preinstall(root, r, want, run) {
  let script;
  try {
    script = JSON.parse(readFileSync10(join9(root, "package.json"), "utf8")).scripts?.preinstall;
  } catch {
    return no("package.json is not readable");
  }
  if (typeof script !== "string") return no("not installed: package.json has no scripts.preinstall");
  if (script !== want) return no("the script differs from what propose_check generates for this rule: not run");
  const { banned, use } = pmChoice(r);
  const code = want.slice(9, -1);
  const agent = (m2) => ({ npm_config_user_agent: `${m2}/9.0.0 node/20` });
  if (!use || !banned.length) return no("no test known for this rule");
  for (const [m2, block] of [[banned[0], true], [use, false]]) {
    const out = run(process.execPath, ["-e", code], { env: agent(m2) });
    if (out.status === null || out.error) return no("not tested: the script did not finish");
    if (out.status !== 0 !== block) return no(`failed its test: it ${block ? "allowed" : "refused"} ${m2}`);
  }
  return { proven: true };
}
function gitignore(root, run) {
  const lines = readFileSync10(join9(root, ".gitignore"), "utf8").split("\n").map((l) => l.trim());
  const missing = ENV_LINES.filter((l) => !lines.includes(l));
  if (missing.length) return no(`not installed: .gitignore lacks ${missing.join(", ")}`);
  for (const [p, ignored] of [[".env", true], [".env.example", false]]) {
    const out = run("git", ["check-ignore", "-q", p]);
    if (out.status === null) return no("not tested: git did not finish");
    if (out.status === 0 !== ignored) return no(`not installed: git ${ignored ? "does not ignore" : "ignores"} ${p}`);
  }
  return { proven: true };
}
function verdict(root, r, want, run) {
  const file3 = r.backedBy;
  if (!existsSync8(join9(root, file3))) return no(`${file3} does not exist`);
  if (want === void 0) return no("no test known for this rule or file");
  if (/(^|\/)pre-push$/.test(file3)) return prePush(root, r, file3, want, run);
  if (file3 === "package.json") return preinstall(root, r, want, run);
  return gitignore(root, run);
}
var backedNote = (r, st) => !r.backedBy ? "" : st?.check?.proven && st.check.file === r.backedBy ? `\u2714 backed by ${r.backedBy}` : `backed by ${r.backedBy} (${st?.check?.reason ?? "not verified yet"})`;
function verifyBacked(root, rules, budgetMs = PROOF_BUDGET_MS) {
  try {
    const backed = rules.filter((r) => r.backedBy && r.status === "active");
    if (!backed.length) return;
    const stats = readStats(root);
    const store = load(root);
    const all = [...store.rules, ...mdRules(root, store.rules)];
    const run = runner(root, Date.now() + budgetMs);
    const done = {};
    for (const r of backed) {
      const check = stats[r.id]?.check;
      const want = expectedText(r, all);
      const key = `${keyOf(root, r.backedBy)}:${sha(want ?? "")}`;
      if (check && check.file === r.backedBy && check.key === key && typeof check.proven === "boolean") continue;
      try {
        const v = verdict(root, r, want, run);
        done[r.id] = { file: r.backedBy, key, proven: v.proven, ...v.reason ? { reason: v.reason } : {} };
      } catch (e) {
        if (e instanceof OutOfTime) break;
        done[r.id] = { file: r.backedBy, proven: false, reason: "could not be verified" };
      }
    }
    if (Object.keys(done).length) updateStats(root, (st) => {
      for (const [id, c] of Object.entries(done)) (st[id] ??= { surfaced: 0 }).check = c;
    });
  } catch {
  }
}

// src/recall/select.ts
import { existsSync as existsSync9 } from "node:fs";
import { join as join10 } from "node:path";
var HOW_RANK = { path: 2, command: 3, tool: 3, topic: 4 };
var plain = (prompt, root) => (root ? prompt.replaceAll(root + "/", "") : prompt).replace(/(^|[\s`(])@(?=[\w.])/g, "$1");
function namedPaths(root, text3) {
  const prompt = plain(text3, root);
  const ticked = [...prompt.matchAll(/`([^`\s]+)`/g)].map((m2) => m2[1]);
  return [.../* @__PURE__ */ new Set([...pathsIn(ticked.join(" ")), ...ticked.filter((t) => existsSync9(join10(root, normPath(t)))).map(normPath), ...pathsIn(prompt).filter((p) => !/[*?{[]/.test(p) && existsSync9(join10(root, p)))])];
}
var tier = (r, how) => r.enforce?.mode === "block" || matchOf(r) ? 0 : r.kind === "lesson" ? 1 : HOW_RANK[how];
function ranked(ms, broken = () => 0, shown = () => 0) {
  return ms.sort((a, b) => tier(a.rule, a.how) - tier(b.rule, b.how) || broken(b.rule.id) - broken(a.rule.id) || shown(a.rule.id) - shown(b.rule.id) || (a.rule.when < b.rule.when ? 1 : a.rule.when > b.rule.when ? -1 : 0));
}
function isLive(r, now = /* @__PURE__ */ new Date()) {
  if (r.status !== "active") return false;
  if (r.expires?.type === "date" && Date.parse(r.expires.at) < now.getTime()) return false;
  return true;
}
function isProjectWide(r) {
  const s = r.scope;
  return !s.paths?.length && !s.tools?.length && !s.commands?.length;
}
var isBriefed = (r, proven = false) => !r.scope.paths?.length && !r.scope.within?.length && !(r.backedBy && proven);
function commandMatches(command, patterns) {
  return !!patterns?.some((p) => {
    const re = safeRegex(p);
    return !!re && testCapped(re, command);
  });
}
function actionMatch(r, s) {
  const sc = r.scope;
  if (isProjectWide(r) || !inWithin(r, { tool: s.tool ?? "", path: s.path, command: s.command, root: s.root, cwd: s.cwd })) return null;
  let how = null;
  if (sc.paths?.length) {
    const targets = s.path ? [normPath(s.path)] : s.command ? pathsIn(s.command) : [];
    if (!targets.some((t) => tokenMatchesAny(t, sc.paths))) return null;
    how = "path";
  }
  if (sc.commands?.length) {
    if (!s.command || !commandMatches(s.command, sc.commands)) return null;
    how = how ?? "command";
  }
  if (sc.tools?.length && !sc.paths?.length && !sc.commands?.length) {
    const t = s.tool?.toLowerCase();
    if (!t || !sc.tools.some((x) => x.toLowerCase() === t)) return null;
    how = "tool";
  }
  return how;
}
function promptMatch(r, prompt, promptWords, named = []) {
  if (r.scope.paths?.length && pathsIn(prompt).some((p) => tokenMatchesAny(p, r.scope.paths))) return "path";
  if (named.length && r.scope.paths?.length) return null;
  if (r.scope.topics?.some((t) => promptWords.has(stem(t.toLowerCase())))) return "topic";
  return null;
}
function select(rules, s, opts = {}) {
  const now = s.now ?? /* @__PURE__ */ new Date();
  const prompt = s.prompt === void 0 ? void 0 : plain(s.prompt, s.root);
  const promptWords = prompt ? words(prompt) : /* @__PURE__ */ new Set();
  const out = [];
  for (const r of rules) {
    if (!isLive(r, now) || opts.exclude?.has(r.id)) continue;
    const how = s.prompt !== void 0 ? promptMatch(r, prompt, promptWords, s.named) : actionMatch(r, s);
    if (how) out.push({ rule: r, how });
  }
  return ranked(out, opts.broken, opts.shown).slice(0, opts.limit ?? 3);
}

// src/curate/report.ts
import { createHash as createHash4 } from "node:crypto";
import { existsSync as existsSync10, statSync as statSync8 } from "node:fs";
import { dirname as dirname5, join as join12 } from "node:path";

// src/lifecycle/anchors.ts
import { lstatSync, readFileSync as readFileSync11 } from "node:fs";
import { join as join11 } from "node:path";

// src/lifecycle/git.ts
import { spawnSync as spawnSync2 } from "node:child_process";
var newG = (root, budgetMs = 1e3) => ({ root, deadline: Date.now() + budgetMs });
var hasGit = (g) => git(g, ["rev-parse", "--is-inside-work-tree"])?.out === "true";
function git(g, args) {
  const left = g.deadline - Date.now();
  if (left <= 0) return void 0;
  const r = spawnSync2("git", args, {
    cwd: g.root,
    encoding: "utf8",
    timeout: Math.min(400, left),
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" }
  });
  if (r.error || r.status === null) return void 0;
  return { code: r.status, out: r.stdout.trim() };
}
var ok = (g, args) => {
  const r = git(g, args);
  return r && r.code === 0 ? r.out : void 0;
};
var commitSha = (g, ref) => ok(g, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
function defaultBranch(g) {
  const head = ok(g, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  for (const name of [head?.replace(/^refs\/remotes\//, ""), "main", "master"]) {
    const sha2 = name ? commitSha(g, `refs/${name.startsWith("origin/") ? "remotes/" : "heads/"}${name}`) : void 0;
    if (name && sha2) return { name, sha: sha2 };
  }
  return void 0;
}
function branchTips(g) {
  const r = ok(g, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/remotes/origin"]);
  if (r === void 0) return void 0;
  const tips = /* @__PURE__ */ new Map();
  for (const line of r.split("\n").filter(Boolean)) {
    const [ref, sha2] = line.split(" ");
    const local = ref.startsWith("refs/heads/");
    const name = ref.replace(/^refs\/(heads|remotes\/origin)\//, "");
    if (name !== "HEAD" && (local || !tips.has(name))) tips.set(name, { ref, sha: sha2 });
  }
  return tips;
}
function reflogTip(g, branch) {
  const lines = ok(g, ["reflog", "HEAD", "--format=%H %gs"])?.split("\n") ?? [];
  const i = lines.findIndex((l) => l.slice(41).startsWith(`checkout: moving from ${branch} to `));
  return i < 0 ? void 0 : lines[i + 1]?.slice(0, 40);
}
function mergedInto(g, sha2) {
  const r = ok(g, ["for-each-ref", `--merged=${sha2}`, "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  return r === void 0 ? void 0 : new Set(r.split("\n").filter(Boolean));
}
function isAncestor(g, a, b) {
  const r = git(g, ["merge-base", "--is-ancestor", a, b]);
  return r && r.code <= 1 ? r.code === 0 : void 0;
}
function holdsWork(g, def, tip) {
  const names = ok(g, ["-c", "core.quotepath=false", "diff", "--name-only", "-z", `${def}...${tip}`]);
  if (names === void 0) return void 0;
  const files = names.split("\0").filter(Boolean);
  if (!files.length || files.length > 200) return false;
  const r = git(g, ["diff", "--quiet", def, tip, "--", ...files]);
  return r && r.code <= 1 ? r.code === 0 : void 0;
}
function renames(g) {
  const out = [];
  const staged = ok(g, ["diff", "--relative", "--cached", "-M", "--name-status", "--diff-filter=R"]) ?? "";
  const past = ok(g, ["log", "--relative", "--diff-filter=R", "--name-status", "-M", "-n", "50", "--format="]) ?? "";
  for (const line of `${staged}
${past}`.split("\n")) {
    const [s, from, to] = line.split("	");
    if (s?.startsWith("R") && from && to) out.push([from, to]);
  }
  return out;
}
function renameStep(all, path) {
  for (const [from, to] of all) {
    if (from === path) return to;
    if (path.startsWith(from + "/")) return to + path.slice(from.length);
    if (from.startsWith(path + "/")) {
      const tail = from.slice(path.length);
      if (to.endsWith(tail)) return to.slice(0, -tail.length);
    }
  }
  return void 0;
}
function renamedTo(all, path) {
  let cur = path;
  for (let i = 0; i < 10; i++) {
    const next = renameStep(all, cur);
    if (next === path) return void 0;
    if (!next) break;
    cur = next;
  }
  return cur === path ? void 0 : cur;
}
function lsFiles(g, args = ["-co"], under) {
  const r = ok(g, ["ls-files", "-z", ...args, "--exclude-standard", ...under ? ["--", under] : []]);
  return r === void 0 ? void 0 : r.split("\0").filter(Boolean);
}

// src/lifecycle/anchors.ts
function fixedPrefix(glob) {
  const g = normPath(glob);
  const i = g.search(/[*?{[]/);
  if (i < 0) return g.replace(/\/+$/, "");
  return g.slice(0, Math.max(0, g.lastIndexOf("/", i))).replace(/\/+$/, "");
}
function pathGone(abs) {
  try {
    lstatSync(abs);
    return false;
  } catch (e) {
    const code = e.code;
    return code === "ENOENT" || code === "ENOTDIR" ? true : void 0;
  }
}
function anchorMissing(root, anchor) {
  const [file3, frag] = [anchor.split("#")[0], anchor.includes("#") ? anchor.slice(anchor.indexOf("#") + 1) : void 0];
  const rel = relInside(root, fixedPrefix(file3) || file3);
  if (rel === void 0 || !rel) return void 0;
  const gone = pathGone(join11(root, rel));
  if (gone !== false) return gone;
  if (frag === void 0) return false;
  try {
    const obj = JSON.parse(readFileSync11(join11(root, rel), "utf8"));
    const [key, ...rest] = frag.split(".");
    return obj?.[key]?.[rest.join(".")] === void 0;
  } catch {
    return void 0;
  }
}
function existingAnchors(root, list) {
  const g = newG(root);
  const files = hasGit(g) ? lsFiles(g) : void 0;
  const kept = (a) => {
    const p = fixedPrefix(a.split("#")[0]);
    return !files || files.some((f) => f === p || f.startsWith(p + "/"));
  };
  return [...new Set(list)].filter((a) => anchorMissing(root, a) === false && kept(a));
}
function deriveAnchors(root, text3, paths, extra = []) {
  let kept = text3;
  for (const m2 of [...text3.matchAll(FORBID)].reverse()) {
    const at2 = m2.index + m2[0].length;
    const clause = CLAUSE.exec(text3.slice(at2))[0];
    if (!/\b(?:edit|touch|modify|change|write|commit|delete|remove|add|overwrite|rename)\b/i.test(clause)) kept = kept.slice(0, at2) + kept.slice(at2 + clause.length);
  }
  const words3 = pathsIn(text3).filter((p) => !/[*?{[]/.test(p) && (kept === text3 || pathsIn(kept).includes(p)));
  return existingAnchors(root, [...extra, ...(paths ?? []).map(fixedPrefix).filter(Boolean), ...words3]);
}

// src/curate/report.ts
import { basename as basename2 } from "node:path";
var DAY = 864e5;
var RETIRE_AFTER_DAYS = 60;
var PRUNE_AFTER_DAYS = 90;
var q = (t) => `"${scrubClip(t, 120, projectRoot())}"`;
var lineRef = (l) => ({ ref: `${l.file}:${l.line}`, text: l.text });
var ruleRef = (r, ctx) => ({ ref: `[${r.id}]`, text: scrub(r.text, ctx).text, rule: r.id });
var live = (r) => r.status === "active" || r.status === "stale";
function sameScope(a, b) {
  const k = (l) => l?.length ? [...l].sort().join("\n") : "";
  return !!k(a.scope.commands) && k(a.scope.commands) === k(b.scope.commands) || !!k(a.scope.paths) && k(a.scope.paths) === k(b.scope.paths);
}
function ruleKind(a, pa, b, pb) {
  const k = compare(pa, pb);
  if (k === "duplicate" || k === "conflict") return k;
  return sameScope(a, b) && [...pa.core].some((w) => pb.core.has(w)) ? "conflict" : k;
}
function hitsFor(root, text3, lines, rules, skip, why) {
  const p = prep(text3, why);
  const out = [];
  const ctx = contextFor(root);
  for (const l of lines) {
    const k = skip?.(l) ? void 0 : compare(p, prep(l.text));
    if (k === "duplicate" || k === "conflict") out.push({ kind: k, other: lineRef(l) });
  }
  for (const r of rules) {
    const k = compare(p, prep(r.text));
    if (k === "duplicate" || k === "conflict") out.push({ kind: k, other: ruleRef(r, ctx) });
  }
  return out.sort((a, b) => a.kind === b.kind ? 0 : a.kind === "conflict" ? -1 : 1);
}
function conflictsSection(root, id, text3, why, others) {
  let hits2;
  try {
    hits2 = hitsFor(root, text3, scan(root).lines, others.filter(live), void 0, why).slice(0, 3);
  } catch {
    return "";
  }
  const lines = [];
  for (const [kind, head] of [["conflict", "Conflicts:"], ["duplicate", "Duplicates:"]]) {
    const mine = hits2.filter((h) => h.kind === kind);
    if (!mine.length) continue;
    lines.push(head);
    for (const { other: o } of mine) {
      const say = kind === "conflict" ? `may contradict the new rule ${id}` : "says the same";
      const act = o.rule ? kind === "conflict" ? `Check with the user; if the new rule replaces it, call update_rule with id ${o.rule} and status "retired".` : `Keep one: call forget for the one that is not needed (id ${o.rule}).` : kind === "conflict" ? "Check with the user, then replace that line (Edit)." : `CLAUDE.md already says this (${o.ref}); kept as the record of who/when/why; it won't be briefed twice.`;
      lines.push(`- ${o.ref} ${q(o.text)} ${say}. ${act}`);
    }
  }
  return lines.join("\n");
}
function inClaudeMd(root, rules) {
  try {
    const lines = once(`mdprep:${root}`, () => scan(root).lines.filter((l) => loadedAtStart(root, l.file)).map((l) => prep(l.text)));
    return new Set(rules.filter((r) => {
      const p = prep(r.text);
      return lines.some((l) => compare(p, l) === "duplicate");
    }).map((r) => r.id));
  } catch {
    return /* @__PURE__ */ new Set();
  }
}
function afterEdit(root, input) {
  const file3 = typeof input.file_path === "string" ? relInside(root, input.file_path) : void 0;
  if (!file3 || !isInstructionFile(file3)) return;
  const ctx = contextFor(root);
  const before = readCache(root).lines;
  const texts = (xs) => new Set(xs.filter((x) => typeof x === "string").flatMap((x) => parseLines(x).map((l) => scrub(l.text, ctx).text)));
  const edits = Array.isArray(input.edits) ? input.edits : [];
  const gone = typeof input.content === "string" ? new Set((before ?? []).filter((l) => l.file === file3).map((l) => l.text)) : texts([input.old_string, ...edits.map((e) => e.old_string)]);
  const mine = new Set([...texts([input.new_string, input.content, ...edits.map((e) => e.new_string)])].filter((t) => !gone.has(t)));
  if (!mine.size) return;
  const { lines } = scan(root);
  const rules = load(root).rules.filter(live);
  const seen = /* @__PURE__ */ new Set();
  const notes = [];
  for (const l of lines.filter((x) => x.file === file3 && mine.has(x.text))) {
    for (const h of hitsFor(root, l.text, lines, rules, (o) => o.file === l.file && o.line === l.line)) {
      const pair = [`${file3}:${l.line}`, h.other.ref].sort().join("|");
      if (seen.has(pair)) continue;
      seen.add(pair);
      notes.push(`${file3}:${l.line} ${q(l.text)} ${h.kind === "conflict" ? "may now contradict" : "now repeats"} ${h.other.ref} ${q(h.other.text)}`);
    }
  }
  if (!notes.length) return;
  const more = notes.length > 3 ? ` (+${notes.length - 3} more)` : "";
  return context("PostToolUse", `never-say-it-twice: ${notes.slice(0, 3).join("; ")}${more}. Check with the user which holds, then edit or delete the other line (or update_rule/forget if it is a remembered rule).`);
}
var MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
var TEMP = new RegExp(`\\bfor now\\b|\\btemporar(?:y|ily)\\b|\\buntil\\s+(?:the\\s+)?(?:\\d{4}-\\d{2}-\\d{2}|${MONTH}\\b)|\\buntil\\b.*\\b(?:is fixed|lands|ships|merges)\\b`, "i");
var FRAMEWORK = /^[A-Z]\w*\.js$/;
var commonDir = (dirs) => {
  const segs = dirs.map((d) => d.split("/"));
  let n = 0;
  while (segs.every((x) => x[n] !== void 0 && x[n] === segs[0][n]) && n < segs[0].length) n++;
  return segs[0].slice(0, n).join("/");
};
function analyze(root) {
  const { files, lines } = scan(root);
  const store = load(root);
  const rules = store.readOnly ? [] : store.rules.filter(live);
  const ctx = contextFor(root);
  const pl = lines.map((l) => prep(l.text));
  const pr = rules.map((r) => prep(r.text));
  const pairs = [];
  const n = Math.min(lines.length, MAX_LINES);
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < n && i < n; j++) {
      const kind = compare(pl[i], pl[j]);
      if (kind) pairs.push({ a: lineRef(lines[i]), b: lineRef(lines[j]), la: lines[i], lb: lines[j], kind });
    }
    for (let j = 0; j < rules.length; j++) {
      const kind = compare(pl[i], pr[j]);
      if (kind === "conflict") pairs.push({ a: lineRef(lines[i]), b: ruleRef(rules[j], ctx), la: lines[i], kind, memory: true });
    }
  }
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const kind = ruleKind(rules[i], pr[i], rules[j], pr[j]);
      if (kind) pairs.push({ a: ruleRef(rules[i], ctx), b: ruleRef(rules[j], ctx), kind, memory: true });
    }
  }
  const stale = [];
  const scoped = [];
  const g = newG(root);
  let ren;
  let lost;
  const wasTracked = (name) => {
    if (!lost) {
      const out = hasGit(g) ? git(g, ["log", "--diff-filter=D", "--name-only", "--format=", "-n", "200"])?.out : "";
      const now = new Set((hasGit(g) ? lsFiles(g) ?? [] : []).map((f) => basename2(f)));
      lost = new Set((out ?? "").split("\n").filter(Boolean).map((f) => basename2(f)).filter((f) => !now.has(f)));
    }
    return lost.has(name);
  };
  for (const l of lines) {
    const dirs = [];
    for (const p of pathsIn(l.text)) {
      if (/[*?{[]/.test(p) || /^https?:/.test(p) || FRAMEWORK.test(p)) continue;
      if (!p.includes("/") && !wasTracked(p)) continue;
      const firm = /\.\w{1,5}$/.test(p) || p.endsWith("/");
      const rel = fixedPrefix(p);
      const near = join12(dirname5(l.file), rel).replace(/^\.\//, "");
      if (firm && anchorMissing(root, rel) && anchorMissing(root, near)) {
        if (NEG_LINE.test(l.text)) continue;
        ren ??= hasGit(g) ? renames(g) : [];
        stale.push({ l, path: p, to: renamedTo(ren, rel) });
      } else if (rel.includes("/") && (!l.file.includes("/") || l.file === ".claude/CLAUDE.md")) {
        try {
          if (anchorMissing(root, rel) === false && statSync8(join12(root, rel)).isDirectory()) dirs.push(rel);
        } catch {
        }
      }
    }
    const common = dirs.length && dirs.length < 3 ? commonDir(dirs) : "";
    if (common) scoped.push({ l, path: common });
  }
  const since = readCache(root).since;
  if (!since) updateCache(root, (x) => void (x.since ??= (/* @__PURE__ */ new Date()).toISOString()));
  const from = Date.parse(since ?? "") || Date.now();
  const stats = readStats(root);
  const retire = rules.filter((r) => r.status === "active" && (r.scope.paths?.length || r.scope.commands?.length) && (stats[r.id]?.surfaced ?? 0) === 0 && !violationCount(stats[r.id])).map((r) => ({ r, days: Math.floor((Date.now() - Math.max(Date.parse(r.when), from)) / DAY) })).filter((x) => x.days >= RETIRE_AFTER_DAYS);
  return { files: files.length, lines: lines.length, pairs, stale, scoped, temp: lines.filter((l) => TEMP.test(l.text)), retire };
}
function hint(root) {
  if (!existsSync10(memoryPaths(root).dir)) return "";
  const c = readCache(root);
  if (c.hintAt && Date.now() - Date.parse(c.hintAt) < DAY) return "";
  const a = analyze(root);
  const mine = a.pairs.filter((p) => p.la);
  const dup = mine.filter((p) => p.kind === "duplicate");
  const con = mine.filter((p) => p.kind === "conflict");
  const parts = [[dup.length, "duplicate"], [con.length, "contradiction"], [a.stale.length, "stale line"]];
  const total = parts.reduce((n, [k]) => n + k, 0);
  const key = total ? createHash4("sha1").update([...dup, ...con].map((p) => `${p.kind}|${p.a.text}|${p.b.text}`).concat(a.stale.map((s) => s.l.raw)).join("\n")).digest("hex").slice(0, 12) : "";
  if (key === (c.hintKey ?? "")) return "";
  updateCache(root, (x) => {
    x.hintKey = key;
    if (total) x.hintAt = (/* @__PURE__ */ new Date()).toISOString();
  });
  if (!total) return "";
  const what2 = parts.filter(([k]) => k).map(([k, w]) => `${k} ${w}${k === 1 ? "" : "s"}`);
  return `CLAUDE.md has ${total} issue${total === 1 ? "" : "s"} (${what2.join(", ")}). Run /tidy when convenient.`;
}
var capped = (items, max = 8) => items.length > max ? [...items.slice(0, max), `(+${items.length - max} more)`] : items;
var Q = (l) => `"${l.part ?? l.raw}"`;
var at = (l) => `${l.file}:${l.line}`;
var what = (l) => l.part ? `the sentence ${Q(l)} from line ${l.line}` : `the line ${Q(l)}`;
function curate(root) {
  const a = analyze(root);
  const sec = [];
  const pairs = (kind) => a.pairs.filter((p) => p.kind === kind);
  sec.push([
    "Duplicates",
    pairs("duplicate").map(
      (p) => p.a.rule && p.b.rule ? `${p.a.ref} ${q(p.a.text)} repeats ${p.b.ref} ${q(p.b.text)}. forget ${p.b.rule}.` : p.memory ? `${p.a.ref} ${q(p.a.text)} repeats rule ${p.b.ref}. CLAUDE.md already says it: forget ${p.b.rule}.` : `${at(p.lb)} ${q(p.b.text)} repeats ${p.a.ref} ${q(p.a.text)}. Edit ${p.lb.file}: delete ${what(p.lb)} (keep ${p.a.ref}).`
    )
  ]);
  const clash = (p) => p.a.rule ? `${p.a.ref} ${q(p.a.text)} may contradict ${p.b.ref} ${q(p.b.text)}. Ask the user which holds; update_rule status "retired" on the other.` : p.memory ? `${at(p.la)} ${Q(p.la)} may contradict rule ${p.b.ref} ${q(p.b.text)}. Ask the user which holds: Edit that line to match the rule, or update_rule/forget ${p.b.rule}.` : `${at(p.la)} ${Q(p.la)} may contradict ${at(p.lb)} ${Q(p.lb)}. Check with the user, then Edit the one that no longer holds.`;
  sec.push(["Contradictions", pairs("conflict").map((p) => clash(p))]);
  sec.push(["Stale lines (the path is gone)", a.stale.map((s) => `${at(s.l)} ${Q(s.l)} names ${s.path}, which no longer exists${s.to ? ` (git shows it moved to ${s.to}: Edit the line to say so)` : ": Edit the line to the new path, or delete it"}.`)]);
  sec.push(["Belongs in scoped memory", a.scoped.map((s) => `${at(s.l)} ${Q(s.l)} is about ${s.path}. remember it with paths ["${s.path}/**"], then Edit ${s.l.file}: delete ${what(s.l)}.`)]);
  sec.push(["Temporary lines", a.temp.map((l) => `${at(l)} ${Q(l)} looks temporary. remember it with an expires, then Edit ${l.file}: delete ${what(l)}.`)]);
  sec.push(["Rules that never came up", a.retire.map((x) => `[${x.r.id}] ${q(scrub(x.r.text, contextFor(root)).text)} was saved ${x.days} days ago and was never surfaced. Retire it? If the user agrees: update_rule id ${x.r.id} status "retired".`)]);
  let n = 0;
  const out = sec.filter(([, items]) => items.length).map(([title, items]) => `${title}:
${capped(items).map((s) => s.startsWith("(+") ? s : `${++n}. ${s}`).join("\n")}`);
  const cut = a.lines > MAX_LINES ? ` Line-against-line checks covered the first ${MAX_LINES} lines only.` : "";
  const head = `Checked ${a.files} instruction file${a.files === 1 ? "" : "s"}, ${a.lines} lines.${cut}`;
  return out.length ? `${head}
${out.join("\n")}
Propose each change to the user one at a time.` : `${head} Nothing to tidy.`;
}
function prune(root) {
  const old = (r) => ["expired", "retired", "superseded"].includes(r.status) && !!r.ended && Date.now() - Date.parse(r.ended.at) > PRUNE_AFTER_DAYS * DAY;
  const store = load(root);
  if (store.readOnly || !store.rules.some(old)) return [];
  const res = mutate(root, (rules) => ({ rules: rules.filter((r) => !old(r)), value: rules.filter(old).map((r) => r.id) }));
  audit(root, { event: "prune", removed: res.value, olderThanDays: PRUNE_AFTER_DAYS });
  return res.value;
}

// src/hooks/recall.ts
function recall(root, payload, rules, situation, channel, state = readSession(root, payload.session_id ?? "unknown"), stats = readStats(root)) {
  const constraints = new Set(rules.filter((r) => r.kind === "constraint").map((r) => r.id));
  const seen = surfacedIn(state, agentKey(payload.agent_id), channel, constraints);
  if (channel === "action" && situation.command) {
    for (const r of rules) if (r.kind === "lesson" && r.scope.commands?.length) seen.delete(r.id);
  }
  if (channel === "talk") for (const id of inClaudeMd(root, rules)) seen.add(id);
  return select(rules, situation, { limit: Infinity, exclude: seen, broken: (id) => violationCount(stats[id]), shown: (id) => stats[id]?.surfaced ?? 0 }).map((m2) => m2.rule);
}
var shownOp = (agent, ids, channel) => (s) => {
  for (const id of ids) {
    if (channel === "talk") (s.surfaced[agent] ??= {})[id] = s.epoch;
    else {
      const call = s.calls[agent] ?? 0;
      const prev = (s.acted[agent] ??= {})[id];
      s.acted[agent][id] = { epoch: s.epoch, call, since: prev?.epoch === s.epoch ? prev.since ?? prev.call : call };
    }
  }
};
function markShown(root, payload, ids, channel, named = []) {
  if (!ids.length && !named.length) return;
  const agent = agentKey(payload.agent_id);
  try {
    updateSession(root, payload.session_id ?? "unknown", (s) => (shownOp(agent, ids, channel)(s), namedOp(named)(s)));
  } catch {
  }
  try {
    countSurfaced(root, ids);
  } catch {
  }
}
function overflow(snap, ids) {
  const fresh = ids.filter((id) => !snap.injected.named?.includes(id));
  return { line: overflowLine(fresh), fresh };
}
var namedOp = (ids) => (s) => {
  if (ids.length) s.injected.named = [.../* @__PURE__ */ new Set([...s.injected.named ?? [], ...ids])].slice(-200);
};
var overflowLine = (ids) => ids.length ? `+${ids.length} more rule${ids.length === 1 ? "" : "s"} ${ids.length === 1 ? "applies" : "apply"} here (${ids.slice(0, 6).join(", ")}${ids.length > 6 ? ", \u2026" : ""}): list_rules for the text.` : "";
function renderRules(title, rules, budgetChars, max = Infinity, line = contextLine) {
  const fit = (budget) => {
    let used = title.length;
    const n2 = rules.findIndex((r, i) => i >= max || (used += line(r).length + 1) > budget);
    return n2 < 0 ? rules.length : n2;
  };
  let n = fit(budgetChars);
  if (n < rules.length) n = fit(budgetChars - 180);
  const included = rules.slice(0, n);
  return { text: included.length ? [title, ...included.map(line)].join("\n") : "", included: included.map((r) => r.id), left: rules.slice(n).map((r) => r.id) };
}
var roomFor = (otherChars) => CONTEXT_CAP - otherChars - 40;
function ruleBlock(title, rules) {
  return [title, ...rules.map(contextLine)].join("\n");
}

// src/hooks/names.ts
var TOOL_PREFIX = "mcp__plugin_never-say-it-twice_memory__";
var tool = (name) => `${TOOL_PREFIX}${name}`;
var isOwnTool = (name) => typeof name === "string" && name.startsWith(TOOL_PREFIX);
var NEEDS_APPROVAL = /* @__PURE__ */ new Set(["allow_once", "forget", "update_rule"]);

// src/hooks/ctx.ts
var MAX_RULE_TEXT = 2 * 1024;
var MAX_PATTERNS = 32;
var MAX_RULES = 500;
var tooBig = (r) => r.text.length > MAX_RULE_TEXT || (r.scope.commands?.length ?? 0) > MAX_PATTERNS || (r.enforce?.match?.commands?.length ?? 0) > MAX_PATTERNS;
var clip2 = (r) => ({
  ...r,
  text: r.text.slice(0, MAX_RULE_TEXT),
  scope: r.scope.commands ? { ...r.scope, commands: r.scope.commands.slice(0, MAX_PATTERNS) } : r.scope,
  ...r.enforce?.match?.commands ? { enforce: { ...r.enforce, match: { ...r.enforce.match, commands: r.enforce.match.commands.slice(0, MAX_PATTERNS) } } } : {}
});
var bounded = (rules) => {
  const kept = rules.length > MAX_RULES ? [...rules].sort((a, b) => a.when < b.when ? 1 : a.when > b.when ? -1 : 0).slice(0, MAX_RULES) : rules;
  return kept.some(tooBig) ? kept.map((r) => tooBig(r) ? clip2(r) : r) : kept;
};
function loadRules(root) {
  const store = load(root);
  return { store, all: store.readOnly ? [] : bounded([...store.rules, ...mdRules(root, store.rules)]) };
}

// src/enforce/saves.ts
var esc2 = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function usesRecommended(r, a) {
  if (!a.command || !matchOf(r)?.commands?.length) return false;
  const progs = recommended(r.text).filter((w) => a.command.includes(w));
  if (!progs.length || hits(r, a)) return false;
  const re = progs.map((w) => `(?<![\\w-])${esc2(w)}(?:[^\\w-]|$)`);
  return hits({ ...r, enforce: { mode: "remind", match: { commands: re } } }, a);
}
var LESSON_PROOF = 2;
function recordEvidence(root, sid, items, action) {
  if (!items.length) return [];
  const at2 = (/* @__PURE__ */ new Date()).toISOString();
  const lines = [];
  const proven = [];
  updateStats(root, (st) => {
    for (const { rule, kind, of } of items) {
      const x = st[rule.id] ??= { surfaced: 0 };
      x[kind] = (x[kind] ?? 0) + 1;
      if (kind === "reminded" || kind === "denied") continue;
      if (!x.evidence?.some((v) => v.session === sid)) lines.push(`\u{1F6E1} rule kept: ${rule.text} (${kind === "confirmed" ? "you confirmed it" : "took the allowed way after a block or failure"})`);
      x.evidence = [...x.evidence ?? [], { at: at2, session: sid, kind, action, ...of ? { of } : {} }].slice(-10);
      const distinct = new Set(x.evidence.filter((v) => v.kind === "alternative").map((v) => v.of)).size;
      if (rule.probation && (kind === "confirmed" || rule.kind === "lesson" && distinct >= LESSON_PROOF)) proven.push(rule.id);
    }
  });
  if (proven.length) {
    try {
      mutate(root, (rules) => ({ rules: rules.map((r) => proven.includes(r.id) ? (({ probation: _p, ...rest }) => rest)(r) : r), value: 0 }));
    } catch {
    }
  }
  return lines;
}
var pathRuleIds = (rules) => rules.filter((r) => matchOf(r)?.paths?.length).map((r) => r.id);
function sinceLast(root) {
  const life = readLife(root);
  const from = life.summaryAt ?? "";
  const all = Object.values(readStats(root));
  const saves = all.reduce((n2, x) => n2 + (x.evidence ?? []).filter((v) => v.at > from).length, 0);
  const breaks = all.reduce((n2, x) => n2 + (x.violations ?? []).filter((v) => v.at > from).length, 0);
  if (!saves && !breaks) return [];
  writeLife2(root, { ...life, summaryAt: (/* @__PURE__ */ new Date()).toISOString() });
  const n = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
  return [`\u{1F6E1} last session: ${[saves ? `${saves} rule${saves === 1 ? "" : "s"} kept` : "", breaks ? n(breaks, "break") : ""].filter(Boolean).join(", ")} (details: /rules score)`];
}
var PROBATION_DAYS = 30;
function decayProbation(root, now = Date.now()) {
  const stats = readStats(root);
  const last = (r) => Math.max(0, ...[r.when, stats[r.id]?.lastSurfaced, ...(stats[r.id]?.evidence ?? []).map((v) => v.at), ...(stats[r.id]?.violations ?? []).map((v) => v.at)].map((d) => Date.parse(d ?? "")).filter(Number.isFinite));
  const old = load(root).rules.filter((r) => r.probation && r.status === "active" && now - last(r) >= PROBATION_DAYS * 864e5).map((r) => r.id);
  if (!old.length) return 0;
  const at2 = new Date(now).toISOString();
  mutate(root, (rules) => {
    for (const r of rules) if (old.includes(r.id) && r.status === "active") Object.assign(r, { status: "retired", ended: { at: at2, why: "never came up while on probation" } });
    return { rules, value: 0 };
  });
  for (const id of old) audit(root, { event: "probation-retired", rule: id });
  return old.length;
}
function foldDenied(root, sid) {
  try {
    if (!readSession(root, sid).owed?.length) return;
    let owed = [];
    updateSession(root, sid, (s) => (owed = s.owed ?? [], delete s.owed));
    const store = load(root);
    const rules = [...store.rules, ...mdRules(root, store.rules)];
    recordEvidence(root, sid, owed.flatMap((id) => rules.filter((r) => r.id === id).map((rule) => ({ rule, kind: "denied" }))), "denied");
  } catch {
  }
}

// src/lifecycle/sweep.ts
import { existsSync as existsSync11, readdirSync as readdirSync4, statSync as statSync9 } from "node:fs";
import { join as join13 } from "node:path";
var hasWild = (p) => /[*?{[]/.test(p);
function walk(root, dir = "", depth = 0, out = { files: [], complete: true }) {
  if (depth > 6 || out.files.length > 2e4) return out.complete = false, out;
  try {
    for (const e of readdirSync4(join13(root, dir), { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(root, rel, depth + 1, out);
      else out.files.push(rel);
    }
  } catch {
    out.complete = false;
  }
  return out;
}
function filesOf(c) {
  if (!c.filesDone) {
    c.filesDone = true;
    const l = c.git ? lsFiles(c.g, ["-co", "-t"]) : void 0;
    c.files = c.git ? l && { files: l.map((e) => e.slice(2)), skipped: l.filter((e) => e.startsWith("S ")).map((e) => e.slice(2)), complete: true } : Date.now() >= c.g.deadline ? void 0 : walk(c.root);
  }
  return c.files;
}
function fileGone(c, path) {
  const fixed = fixedPrefix(path);
  if (fixed && relInside(c.root, fixed) === void 0) return "unknown";
  if (!hasWild(path)) return pathGone(join13(c.root, path)) ?? "unknown";
  const l = filesOf(c);
  if (!l) return "unknown";
  const there = (fs) => fs.some((f) => matchesGlob(f, path) && existsSync11(join13(c.root, f)));
  if (there(l.files)) return false;
  if (l.skipped?.some((f) => matchesGlob(f, path))) return "unknown";
  const fp = fixedPrefix(path);
  let all = l.files;
  if (c.git) {
    const ign = lsFiles(c.g, ["-o", "-i"], fp);
    if (!ign) return "unknown";
    if (there(ign)) return false;
    all = [...all, ...ign];
  }
  const folder = (f) => {
    try {
      return statSync9(join13(c.root, f)).isDirectory();
    } catch {
      return false;
    }
  };
  if (all.some((f) => (!fp || f === fp || fp.startsWith(f + "/") || f.startsWith(fp + "/")) && folder(f))) return "unknown";
  return l.complete && !/(^|\/)(node_modules|\.git)(\/|$)/.test(path) ? true : "unknown";
}
var setOf = (c, sha2) => {
  if (!c.sets.has(sha2)) c.sets.set(sha2, mergedInto(c.g, sha2));
  return c.sets.get(sha2);
};
function squashed(c, def, tip, base) {
  if (def === base) return false;
  const key = `${tip}|${def}`;
  const hit = c.life.squash[key] ?? c.squash[key];
  if (hit !== void 0) return c.squash[key] = hit;
  const v = holdsWork(c.g, def, tip);
  if (v !== void 0) c.squash[key] = v;
  return v;
}
function branchState(c, e) {
  if (!c.defDone) {
    c.defDone = true;
    c.def = defaultBranch(c.g);
  }
  if (!c.tipsDone) {
    c.tipsDone = true;
    c.tips = branchTips(c.g);
  }
  const def = c.def;
  if (!def || !c.tips) return void 0;
  const base = e.base ?? (c.life.bases[e.branch] ??= def.sha);
  const t = c.tips.get(e.branch);
  if (t) {
    const nowork = setOf(c, base)?.has(t.ref);
    const inDef = setOf(c, def.sha)?.has(t.ref);
    if (nowork === void 0 || inDef === void 0) return void 0;
    if (nowork) return "open";
    c.life.tips[e.branch] = t.sha;
    const done2 = inDef || squashed(c, def.sha, t.sha, base);
    return done2 === void 0 ? void 0 : done2 ? "merged" : "open";
  }
  let seen = c.life.tips[e.branch];
  if (!seen) {
    const r = reflogTip(c.g, e.branch);
    if (r && isAncestor(c.g, r, base) === false) seen = r;
  }
  if (!seen) return def.sha === base ? "waiting" : "unresolved";
  const done = isAncestor(c.g, seen, def.sha) || squashed(c, def.sha, seen, base);
  return done === void 0 ? void 0 : done ? "merged" : "lost";
}
function checkExpiry(r, c) {
  const e = r.expires;
  if (!e || e.type === "manual") return "ok";
  if (e.type === "date") return Date.parse(e.at) < c.now.getTime() ? { status: "expired", why: `${e.at.slice(0, 10)} has passed` } : "ok";
  if (e.type === "until-file-gone") {
    const gone = fileGone(c, e.path);
    return gone === "unknown" ? "unknown" : gone ? { status: "expired", why: `${e.path} is gone` } : "ok";
  }
  if (!c.git) return "unknown";
  const s = branchState(c, e);
  if (s === "merged") return { status: "expired", why: `${e.branch} merged into ${c.def.name}` };
  if (s === "lost")
    c.notes.push(`Branch ${e.branch} is gone and git can't show it merged, so "${short(r.text)}" [${r.id}] still applies. Ask the user whether ${e.branch} was merged; if so, update_rule id ${r.id} merged: true (the user approves it).`);
  if (s === "unresolved")
    c.notes.push(`Can't find branch ${e.branch} and ${c.def.name} has new commits since the rule was saved, so "${short(r.text)}" [${r.id}] still applies. Ask the user whether ${e.branch} was merged; if so, update_rule id ${r.id} merged: true (the user approves it).`);
  return s === void 0 ? "unknown" : "ok";
}
function mergeState(root, e) {
  const g = newG(root);
  const c = { root, g, git: hasGit(g), now: /* @__PURE__ */ new Date(), life: readLife(root), moves: [], notes: [], sets: /* @__PURE__ */ new Map(), squash: {} };
  return { state: c.git ? branchState(c, e) : void 0, def: c.def?.name };
}
function checkAnchors(r, c) {
  const gone = [];
  let unknown = false;
  for (const a of r.anchors ?? []) {
    const m2 = anchorMissing(c.root, a);
    if (m2 === void 0) unknown = true;
    else if (m2) {
      const path = a.split("#")[0];
      const to = a === path ? renamedTo(c.ren ??= [...c.moves, ...c.git ? renames(c.g) : []], path) : void 0;
      gone.push(`${a} is gone${to ? `; git shows it renamed to ${to}` : ""}`);
    }
  }
  if (gone.length) return { status: "stale", why: scrubClip(gone.join("; "), 300, c.root, "") };
  return unknown ? "unknown" : "ok";
}
function evaluate(r, c) {
  const e = checkExpiry(r, c);
  const ended = typeof e === "object" && e.status === "expired";
  const a = ended ? "ok" : checkAnchors(r, c);
  const v = ended ? e : typeof a === "object" ? a : null;
  if (v) return v.status === r.status ? null : v;
  return r.status === "stale" && e === "ok" && a === "ok" ? { status: "active", why: "what it points at is back" } : null;
}
var pathOnly = (r) => (r.status === "active" || r.status === "stale") && r.kind === "constraint" && !!r.scope.paths?.length && !r.enforce?.match;
var found = (r) => matchOf({ ...r, scope: { ...r.scope, paths: void 0 } });
var lowered = (r) => pathOnly(r) && r.enforce?.mode === "block" && !found(r);
function migrateScopeOnly(root, rules) {
  if (!rules.some((r) => pathOnly(r) && (lowered(r) || found(r)))) return [];
  return mutate(root, (all) => {
    const low = [];
    for (const r of all) {
      if (!pathOnly(r)) continue;
      const m2 = found(r);
      if (m2) r.enforce = { ...r.enforce, mode: r.enforce?.mode ?? "remind", match: m2, derived: true };
      else if (r.enforce?.mode === "block") r.enforce = { ...r.enforce, mode: "remind" }, low.push(r);
    }
    const notes = low.length ? [`${low.length} rule(s) named no forbidden action and only remind now (they blocked every edit in their folder; say what is forbidden with update_rule enforce.match to block again): ${low.map((r) => `[${r.id}] "${short(r.text)}"`).join("; ")}`] : [];
    return { rules: all, value: notes };
  }).value;
}
function checkSources(root) {
  const raw = readStore(memoryPaths(root)).rules.filter((r) => r.source && r.status === "active");
  const place = (r) => {
    try {
      return sourceLine(root, r) ?? null;
    } catch {
      return void 0;
    }
  };
  const life = readLife(root);
  const was = new Set(life.srcGone);
  const gone = /* @__PURE__ */ new Set();
  const out = [];
  let moved = false;
  for (const r of raw) {
    const l = place(r);
    if (l === void 0 && was.has(r.id)) gone.add(r.id);
    else if (l === null) {
      gone.add(r.id);
      if (!was.has(r.id)) out.push({ id: r.id, text: r.text, from: "active", to: "expired", why: sourceGoneWhy(r) });
    } else if (l && (l.file !== r.source.file || l.line !== r.source.line)) moved = true;
  }
  if (moved)
    mutate(root, (all) => {
      for (const r of all) {
        const l = r.source && r.status === "active" ? place(r) : void 0;
        if (l) r.source = { ...r.source, file: l.file, line: l.line };
      }
      return { rules: all, value: 0 };
    });
  if (out.length) updateStats(root, (st) => void out.forEach((c) => delete st[c.id]));
  if (out.length || gone.size !== was.size) writeLife2(root, { ...life, srcGone: [...gone] });
  return out;
}
function sweep(root, opts = {}) {
  const store = load(root);
  const retired = store.readOnly || opts.only ? [] : checkSources(root);
  const migrated = store.readOnly || opts.only ? [] : migrateScopeOnly(root, store.rules);
  const rules = store.readOnly ? [] : store.rules.filter((r) => (r.status === "active" || r.status === "stale") && (opts.only?.(r) ?? true));
  if (!rules.length) return { changes: retired, checked: 0, notes: migrated };
  const g = newG(root, opts.budgetMs);
  const life = readLife(root);
  const delta = /* @__PURE__ */ new Map();
  const c = { root, g, git: hasGit(g), now: /* @__PURE__ */ new Date(), life, moves: opts.moves ?? [], notes: [], sets: /* @__PURE__ */ new Map(), squash: {} };
  const clean3 = (t) => scrub(t, contextFor(root)).text;
  const at2 = c.now.toISOString();
  const changes = [...retired];
  const expired = /* @__PURE__ */ new Map();
  const pending = [];
  const spec = (r) => ({ expires: JSON.stringify(r.expires), anchors: JSON.stringify(r.anchors) });
  const evaluated = new Map(rules.map((r) => [r.id, spec(r)]));
  for (const r of rules) {
    const v = evaluate(r, c);
    if (v) pending.push({ r, v, why: clean3(v.why) });
  }
  opts.beforeCommit?.();
  const fresh = new Map(readStore(memoryPaths(root)).rules.map((r) => [r.id, r]));
  for (const { r, v, why } of pending) {
    if (v.status === "expired") {
      expired.set(r.id, { why, spec: evaluated.get(r.id).expires });
      continue;
    }
    if (JSON.stringify(fresh.get(r.id)?.anchors) !== evaluated.get(r.id).anchors) continue;
    delta.set(r.id, v.status === "stale" ? { why, at: at2 } : void 0);
    changes.push({ id: r.id, text: r.text, from: r.status, to: v.status, why });
  }
  if (expired.size) {
    const done = mutate(root, (all) => {
      const done2 = [];
      for (const r of all) {
        const x = expired.get(r.id);
        if (!x || r.status !== "active" || JSON.stringify(r.expires) !== x.spec) continue;
        r.status = "expired";
        r.ended = { at: at2, why: x.why };
        done2.push(r.id);
      }
      return { rules: all, value: done2 };
    }).value;
    for (const id of done) {
      const r = rules.find((x) => x.id === id);
      delta.set(id, void 0);
      changes.push({ id, text: r.text, from: r.status, to: "expired", why: expired.get(id).why });
    }
  }
  if (!opts.only) life.squash = c.squash;
  else Object.assign(life.squash, c.squash);
  try {
    const cur = readLife(root);
    const out = { ...cur, tips: life.tips, bases: life.bases, squash: life.squash, stale: { ...cur.stale } };
    for (const [id, v] of delta) v ? out.stale[id] = v : delete out.stale[id];
    if (JSON.stringify(out) !== JSON.stringify(cur)) writeLife2(root, out);
  } catch {
  }
  if (changes.length) audit(root, { event: "lifecycle", changes: changes.map((x) => ({ id: x.id, to: x.to, why: x.why })) });
  return { changes, checked: rules.length, notes: [...migrated, ...c.notes] };
}
var SWITCHES = /\bgit (checkout|switch|pull|merge|rebase|reset|restore|stash)\b/;
var MOVES = /\b(rm|mv|git (mv|rm|commit))\b/;
function commandFilter(command, root) {
  const switches = SWITCHES.test(command);
  if (!switches && !MOVES.test(command)) return void 0;
  const rel = (w) => relInside(root, w.replace(/^["']|["']$/g, "")) || void 0;
  const words3 = command.split(/[\s|<>&;()"'`=,]+/).map(rel).filter((t) => !!t);
  const m2 = /\b(?:git )?mv\s+([^;&|\n]*)/.exec(command);
  const ops = (m2?.[1] ?? "").split(/\s+/).filter((t) => t && !t.startsWith("-")).map(rel);
  const moves = ops.length === 2 && ops[0] && ops[1] ? [[ops[0], ops[1]]] : [];
  const only = (r) => {
    if (switches) return true;
    if (/\bgit commit\b/.test(command) && r.expires?.type === "until-merged") return true;
    const points = [...(r.anchors ?? []).map((a) => a.split("#")[0]), ...r.expires?.type === "until-file-gone" ? [r.expires.path] : []];
    return points.some((a) => words3.some((w) => a === w || a.startsWith(w + "/") || w.startsWith(a + "/")));
  };
  return { only, moves };
}
var short = (t) => scrubClip(t, 90, projectRoot());
function staleBlock(items) {
  if (!items.length) return "";
  const lines = items.slice(0, 5).map((x) => `- ${short(x.text)} [${x.id}] (${x.why})`);
  if (items.length > 5) lines.push(`- ...and ${items.length - 5} more: see list_rules with status all.`);
  return `These rules point at things that no longer exist. Ask the user whether to update or forget them (update_rule with new paths, or status "active" to keep a rule as it is; or forget):
${lines.join("\n")}`;
}
function report(changes) {
  const user = [];
  const claude = [];
  for (const x of changes.filter((c) => c.to === "expired")) {
    user.push(`\u231B expired: ${short(x.text)} (${x.why})`);
    claude.push(`No longer applies, the restriction is lifted: ${short(x.text)} (${x.why})`);
  }
  const stale = changes.filter((c) => c.to === "stale");
  if (stale.length) {
    const shown = stale.slice(0, 3).map((x) => `${short(x.text)} (${x.why})`);
    if (stale.length > 3) shown.push(`and ${stale.length - 3} more`);
    user.push(`\u26A0 ${stale.length} rule${stale.length === 1 ? "" : "s"} may be stale: ${shown.join("; ")}`);
  }
  const back = changes.filter((c) => c.to === "active");
  if (back.length) user.push(`\u2713 active again: ${back.map((x) => short(x.text)).join("; ")}`);
  return { user, claude };
}

// src/hooks/session-start.ts
var MAX_BRIEF = 12;
function withScope(r) {
  const s = r.scope;
  const about = [s.commands?.length ? s.commands.map(readable).join(", ") : "", s.tools?.length ? `tools ${s.tools.join(", ")}` : ""].filter(Boolean);
  return about.length ? { ...r, text: `${r.text} [applies to: ${about.join("; ")}]` } : r;
}
var sessionStart = (payload, root) => {
  const sid = payload.session_id ?? "unknown";
  if (payload.source === "compact" || payload.source === "clear") {
    updateSession(root, sid, (s) => {
      s.epoch++;
      s.injected = { chars: 0, events: 0 };
    });
  } else cleanupSessions(root);
  let changes = [];
  let lost = [];
  let faded = "";
  if (payload.source !== "compact" && payload.source !== "clear") {
    try {
      ({ changes, notes: lost } = sweep(root));
    } catch {
    }
    try {
      const n = decayProbation(root);
      if (n) faded = `\u{1F342} retired ${n} unused learned rule${n === 1 ? "" : "s"} (they never came up in ${PROBATION_DAYS} days)`;
    } catch {
    }
    try {
      verifyBacked(root, load(root).rules);
    } catch {
    }
    try {
      prune(root);
    } catch {
    }
  }
  const store = load(root);
  if (store.readOnly) {
    return context(
      "SessionStart",
      `never-say-it-twice: project memory is paused: ${store.readOnly}. Nothing will be remembered until .claude/memory/rules.json is fixed. Tell the user once.`
    );
  }
  try {
    const md = memoryPaths(root).rulesmd;
    if (store.rules.some((r) => r.status === "active") && !existsSync12(md)) persist(root, "rulesmd", md, store.rules);
  } catch {
  }
  const live2 = store.rules.filter((r) => isLive(r));
  const rep = report(changes);
  const staleRules = store.rules.filter((r) => r.status === "stale").map((r) => ({ id: r.id, text: r.text, why: r.ended?.why ?? "something it points at is gone" }));
  const key = staleRules.map((r) => r.id).sort().join(",");
  const life = readLife(root);
  const stale = key !== (life.staleShown ?? "") ? staleBlock(staleRules) : "";
  if (key !== (life.staleShown ?? "")) {
    try {
      writeLife2(root, { ...life, staleShown: key });
    } catch {
    }
  }
  let tidy2 = "";
  let kept = faded ? [faded] : [];
  if (payload.source !== "compact" && payload.source !== "clear") {
    try {
      kept.push(...sinceLast(root));
    } catch {
    }
    try {
      tidy2 = hint(root);
    } catch {
    }
  }
  const notes = [...rep.claude, ...lost, stale, tidy2].filter(Boolean);
  const finish = (lines2) => ({ ...context("SessionStart", [...lines2, ...notes].join("\n")), ...rep.user.length + kept.length ? { systemMessage: [...rep.user, ...kept].join("\n") } : {} });
  if (live2.length === 0) {
    const mdCount = mdRules(root, store.rules).length;
    return finish(
      store.rules.length ? [`Project memory (never-say-it-twice) has no active rules. To keep a new lasting rule: ${tool("remember")}.`] : mdCount ? [`Project memory (never-say-it-twice) is on: it watches ${mdCount} rule${mdCount === 1 ? "" : "s"} from CLAUDE.md (ids md_\u2026: ${tool("list_rules")}). When the user states a lasting rule, preference or decision, save it with ${tool("remember")}.`] : [`Project memory (never-say-it-twice) is on and empty. When the user states a lasting rule, preference or decision, save it with ${tool("remember")}.`]
    );
  }
  const dup = inClaudeMd(root, live2);
  const seen = payload.source === "resume" ? surfacedIn(readSession(root, payload.session_id ?? "unknown"), agentKey(payload.agent_id), "talk") : /* @__PURE__ */ new Set();
  const stats = readStats(root);
  const briefed = (r) => isBriefed(r, stats[r.id]?.check?.proven === true && stats[r.id]?.check?.file === r.backedBy);
  const pool = ranked(live2.filter((r) => briefed(r) && !dup.has(r.id) && !seen.has(r.id)).map((rule) => ({ rule, how: "topic" })), (id) => violationCount(stats[id]), (id) => stats[id]?.surfaced ?? 0).map((m2) => m2.rule);
  const scoped = live2.filter((r) => !briefed(r)).length;
  const head = `Project memory (never-say-it-twice). To keep a new lasting rule: ${tool("remember")}.`;
  const tail = [];
  if (scoped > 0) tail.push(`${scoped} more rule${scoped === 1 ? " applies" : "s apply"} to specific folders; ${scoped === 1 ? "it" : "they"} will be shown when those files are touched.`);
  const total = store.rules.length + mdRules(root, store.rules).length;
  if (total > MAX_RULES) tail.push(`${total - MAX_RULES} rule${total - MAX_RULES === 1 ? " is" : "s are"} over the ${MAX_RULES} checked on each tool call (newest first), so the oldest are neither enforced nor recalled: retire the ones no longer needed (${tool("forget")}).`);
  const rendered = renderRules("Rules for this project:", pool, roomFor([head, ...tail, ...notes].join("\n").length), MAX_BRIEF, (r) => contextLine(withScope(r)));
  const lines = [head, rendered.text, overflowLine(rendered.left), ...tail].filter(Boolean);
  const out = finish(lines);
  markShown(root, payload, rendered.included, "talk");
  return out;
};

// src/hooks/prompt.ts
import { closeSync as closeSync3, fstatSync, openSync as openSync3, readSync } from "node:fs";

// src/capture/phrases.ts
var START = String.raw`(?:^|[.!?]\s+|\n\s*)`;
var STRONG = [
  /\bfrom now on\b/i,
  /\bgoing forward\b/i,
  /\bwe(?:'|’)?(?:ve| have)? (?:switched|moved|migrated) (?:to|from|over)\b/i,
  new RegExp(`${START}avoid\\b`, "i"),
  new RegExp(`${START}prefer\\b[^.?!]*\\b(?:over|instead|rather than)\\b`, "i"),
  /\bwe(?:'|’)re now (?:on|using)\b|\bwe are now (?:on|using)\b/i,
  /\bno longer use\b/i,
  // "always"/"never" state a rule at sentence start or after you/we/I, not inside "it never returns…" or "why does this always fail".
  new RegExp(`${START}(?:always|never)\\b(?!\\s+mind)`, "i"),
  /\b(?:you|we|i)\s+(?:(?:should|must|will)\s+)?(?:always|never)\s+\w+/i,
  /\b(?:should|must) (?:always|never)\b/i,
  /\b(?:don'?t|do not|never)\b[^.?!]{0,80}\buntil\b/i,
  /\buntil\b[^.?!]{0,60}\b(?:merged|released|deployed|shipped|launched|finished|fixed|done)\b/i,
  /\bremember (?:that|to|this)\b/i,
  /\bwe (?:decided|agreed|chose|settled on)\b/i,
  /\bthe rule is\b/i,
  /\bstop (?:doing|using|adding|running|creating)\b/i,
  /\b(?:we|i) (?:prefer|want you to)\b/i,
  /\b(?:use|run|prefer)\b[^.?!]{1,40}\binstead of\b/i,
  /\b(?:is|are) (?:off[- ]limits|frozen|deprecated)\b/i,
  /^\s*(?:put|keep|place|store)\b.{1,40}\b(?:in|under|inside)\s+\S*[/.]\S*/i
];
var HABIT = [
  /\bwe (?:use|run|deploy|ship|target|write)\b/i,
  /\bwe(?:'|’)re on\b|\bwe are on\b/i,
  /\b(?:goes|go|live|lives|belongs?) (?:next to|under|in [\w.-]*[/.][\w.-]*|in .{0,30} next to)/i,
  // "lives in config/", "lives in config/app.yaml", not "goes in the header"
  /\bin (?:this|our) (?:project|repo|repository|codebase|team)\b(?!['’]s)/i,
  /\bmake sure (?:to|you|that|we)\b/i
];
var HABIT_STRICT = [/\bis (?:only|never)\b/i, new RegExp(`${START}prefer\\b`, "i")];
var TASK = /^\s*(?:add|fix|create|implement|refactor|write|update|make(?! sure)|build)\b|\b(?:can you|please)\b/i;
var DONT_VERB = /\b(?:don'?t|do not)\s+(ever\s+)?(?:use|touch|edit|change|modify|run|commit|push|delete|remove|add|install|import|call|rename)\b/gi;
var TARGET = /[\w.-]+\/[\w.-]*|\w\.[a-z]{1,5}\b|\b(?:files?|folders?|director(?:y|ies)|modules?|packages?|dependenc(?:y|ies)|configs?|tests?|migrations?|branch(?:es)?|main|master|prod|production|generated|lockfile|npm|yarn|pnpm|pip|git|docker|jest|vitest|eslint|prettier|webpack|vite)\b/i;
function strongDont(text3) {
  for (const m2 of text3.matchAll(DONT_VERB)) {
    if (m2[1]) return true;
    const after = text3.slice(m2.index + m2[0].length).match(/^[^.?!\n]*/)?.[0] ?? "";
    if (/^\s*(?:it|this|that|yet|now|just)\b/i.test(after)) continue;
    if (/\b(?:again|anymore|any more)\b/i.test(after)) return true;
    if (TARGET.test(after.split(/\s+/).slice(0, 7).join(" "))) return true;
  }
  return false;
}
var NORMATIVE = /\b(?:don'?t|do not|never|always|should(?:n'?t)?|must(?:n'?t)?)\b|\buse\b[^.?!]{1,40}\binstead\b/i;
var NO_CONTENT = String.raw`(?!(?:worries|worry|thanks|thank|problem|rush|need|let me|let's|i'll|i will|hold on|wait|never ?mind|sorry|idea)\b)`;
var WEAK = [
  // A correction opens the message and has something after it.
  new RegExp(String.raw`^\s*(?:no|nope|wrong|actually|not quite|that'?s not|that is not|incorrect)\b[,:\s-]+${NO_CONTENT}\S+(?:\s+\S+){2,}`, "i"),
  /\bthat'?s why\b/i,
  /\bthe reason (?:is|was)\b/i,
  /^\s*because\b[^.?!]{3,}/i,
  // a reason given on its own, as the answer to "why?"
  /\bit (?:should|must) be\b/i
];
var QUESTION = /^\s*(?:how|what|why|when|where|which|who|can|could|should|would|is|are|do|does|did|will)\b[^\n]*\?\s*$/i;
function isWeak(text3) {
  if (WEAK.some((r) => r.test(text3))) return true;
  return /\b(?:because|since)\b[^.?!]{3,}/i.test(text3) && NORMATIVE.test(text3);
}
function detect(prompt) {
  const text3 = prompt.slice(0, 4e3);
  const short2 = HABIT.some((r) => r.test(text3)) && !/\?/.test(text3) && text3.length < 120 && !TASK.test(text3);
  const habit = HABIT.some((r) => r.test(text3)) || HABIT_STRICT.some((r) => r.test(text3));
  let tier2 = STRONG.some((r) => r.test(text3)) || strongDont(text3) || short2 || habit && NORMATIVE.test(text3) ? "strong" : habit || isWeak(text3) ? "weak" : null;
  if (tier2 && QUESTION.test(text3.trim())) tier2 = tier2 === "strong" ? "weak" : null;
  return tier2;
}

// src/enforce/violations.ts
import { createHash as createHash7 } from "node:crypto";

// src/learn/failure.ts
import { createHash as createHash5 } from "node:crypto";
import { existsSync as existsSync13, mkdirSync as mkdirSync6, readFileSync as readFileSync14 } from "node:fs";
import { join as join15 } from "node:path";

// src/config.ts
import { readFileSync as readFileSync13 } from "node:fs";
import { join as join14 } from "node:path";
function parse2(v) {
  if (typeof v === "boolean") return v ? "auto" : "ask";
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (["auto", "true", "1", "yes", "on"].includes(s)) return "auto";
  if (["ask", "false", "0", "no", "off"].includes(s)) return "ask";
  return null;
}
function setting(root, envName, key, optionName) {
  const fromEnv = parse2(process.env[envName]);
  if (fromEnv) return fromEnv;
  try {
    const cfg = JSON.parse(readFileSync13(join14(memoryPaths(root).dir, "config.json"), "utf8"));
    const fromFile = parse2(cfg[key]);
    if (fromFile) return fromFile;
  } catch {
  }
  return parse2(process.env[optionName]);
}
function approveMode(root) {
  return setting(root, "NSIT_APPROVE_MEMORY_TOOLS", "approveMemoryTools", "CLAUDE_PLUGIN_OPTION_AUTO_APPROVE_MEMORY_TOOLS") ?? "auto";
}
function shareFailures(root) {
  return setting(root, "NSIT_SHARE_FAILURES", "shareFailures", "CLAUDE_PLUGIN_OPTION_SHARE_FAILURES") === "auto";
}

// src/learn/command.ts
import { basename as basename3 } from "node:path";
var FAMILIES = {
  js: ["npm", "pnpm", "yarn", "bun", "npx", "node", "tsx", "vitest", "jest"],
  py: ["python", "python3", "pip", "pytest", "uv", "poetry", "pipenv"],
  make: ["make", "just", "task"],
  rust: ["cargo"],
  go: ["go"],
  docker: ["docker", "docker-compose", "podman"],
  jvm: ["gradle", "gradlew", "mvn", "mvnw"],
  ruby: ["bundle", "rake", "rails", "rspec"],
  php: ["php", "composer", "artisan"],
  dotnet: ["dotnet"]
};
var FAMILY = new Map(Object.entries(FAMILIES).flatMap(([f, ps]) => ps.map((p) => [p, f])));
var PACKAGE_MANAGERS = /* @__PURE__ */ new Set(["npm", "pnpm", "yarn", "bun"]);
var INSPECTION = /* @__PURE__ */ new Set(["ls", "cat", "which", "test", "[", "grep"]);
function commandFamily(command) {
  const [prog2 = "", sub = ""] = squash(command).split(" ");
  return [prog2.split("/").pop(), /^[a-z][a-z0-9:-]*$/i.test(sub) ? sub : ""].filter(Boolean).join(" ").slice(0, 60);
}
var squash = (command) => command.trim().replace(/\s+/g, " ");
var TOKEN = /&&|\|\||[;|\n]|(?:[^\s'"&|;]|&(?!&)|'[^']*'|"[^"]*")+/g;
var FILTERS = /* @__PURE__ */ new Set(["tail", "head", "grep", "less", "more", "wc", "sort", "uniq", "cut", "tee", "awk", "sed", "cat"]);
var esc3 = (w) => w.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");
function chain(command) {
  const out = [[[]]];
  for (const t of command.match(TOKEN) ?? []) {
    if (t === "&&" || t === "||" || t === ";" || t === "\n") out.push([[]]);
    else if (t === "|") out.at(-1).push([]);
    else out.at(-1).at(-1).push(t);
  }
  return out.filter((c) => c[0].length);
}
function parseCommand(command, error = "") {
  const found2 = chain(command).flatMap((stages) => {
    const t = [...stages[0]];
    const lead = [];
    for (; ; ) {
      const w = t[0];
      if (w === void 0) return [];
      if (/^[A-Za-z_]\w*=/.test(w) || w === "time" || w === "env") t.shift();
      else if (w === "sudo") {
        t.shift();
        while (t[0]?.startsWith("-")) t.splice(0, /^-[ug]$/.test(t[0]) ? 2 : 1);
      } else if (w === "npx" || w === "bunx") lead.push(t.shift());
      else if ((w === "pnpm" || w === "yarn") && (t[1] === "exec" || t[1] === "dlx")) lead.push(...t.splice(0, 2));
      else break;
    }
    if (/^(?:cd|pushd|popd)$/.test(t[0])) return [];
    const base = basename3(t[0]);
    const words3 = [base];
    if (t[1] === "-m" && t[2]) words3.push("-m", t[2]);
    else if (t[1] && /^[a-z][\w:-]*$/.test(t[1])) {
      words3.push(t[1]);
      if (t[1] === "run" && t[2] && /^[\w:.-]+$/.test(t[2])) words3.push(t[2]);
    }
    const last = stages.length > 1 ? basename3(stages.at(-1)[0] ?? "") : "";
    return [{ lead, words: words3, base, filtered: FILTERS.has(last) }];
  });
  const named = (f) => new RegExp(`(?:^|[^\\w-])${f.words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}(?![\\w-])`, "i").test(error);
  const x = found2.length === 1 ? found2[0] : found2.find(named);
  const pick = x ?? found2.at(-1);
  if (!pick) return void 0;
  const program = pick.words.join(" ");
  const prefix = WRAPPER_PREFIX;
  const built = prefix + [...pick.lead, ...pick.words].map(esc3).join("\\s+") + "(?:\\s|$)";
  const regex2 = x && !patternProblem(built) ? built : void 0;
  const script = PACKAGE_MANAGERS.has(pick.base) && pick.words[1] === "run" ? pick.words[2] : void 0;
  return { program, base: pick.base, family: FAMILY.get(pick.base) ?? pick.base, filtered: pick.filtered, ...regex2 ? { regex: regex2 } : {}, ...script ? { script } : {} };
}
function distinguish(regex2, working) {
  const m2 = new RegExp(regex2).exec(working);
  if (!m2) return regex2;
  const next = (working.slice(m2.index + m2[0].length).match(TOKEN) ?? [])[0];
  if (!next || /^(?:&&|\|\||[;|\n])$/.test(next)) return void 0;
  const ch = (c) => /\w/.test(c) ? c : `\\${c}`;
  const alts = [`[^\\s${ch(next[0])}]\\S*`];
  for (let k = 1; k <= next.length; k++) alts.push([...next.slice(0, k)].map(ch).join("") + (k < next.length ? `(?:[^\\s${ch(next[k])}]\\S*|\\s|$)` : "\\S+"));
  const out = `${regex2}(?:$|\\s*(?:${alts.join("|")}))`;
  return next.length > 12 || patternProblem(out) || new RegExp(out).test(working) ? void 0 : out;
}
var isLookup = (p, command) => INSPECTION.has(p.base) || /(?:^|\s)(?:-v|-V|--version|-h|--help)(?:\s|$)/.test(command);
function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
var isTypo = (failed2, worked) => failed2 !== worked && distance(failed2, worked) <= 2 && !(FAMILY.has(failed2) && FAMILY.has(worked));
var isTransient = (error) => /ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up|\b5\d\d\s|rate limit|429/i.test(error);
var isHowTo = (text3) => /command not found|not recognized as|Missing script|No module named|no test specified|not set\b|is undefined|unbound variable|unknown (?:command|option|flag)|unrecognized (?:command|option|arguments?)|No rule to make target|No targets specified|no makefile|ENOENT|\busage:|missing (?:required )?(?:argument|option|parameter|flag|--\w)|requires? an? (?:argument|value)|(?:pass|use|try) --\w/i.test(text3);

// src/learn/failure.ts
var BEST = /\S*Error\b|error[:\[]|npm ERR!|fatal:/;
var KEY = /error|fail|not found|cannot|can't|unknown|missing|denied|refused|invalid|no such|unrecognized|requires?|must|not set|undefined/i;
var NOISE = /^(?:>|Exit code \d+|Error: Exit code \d+|[✓✔×❯]|PASS\b|FAIL\b|=+)/;
function keyLine(text3) {
  const lines = text3.split("\n").map((l) => l.trim()).filter((l) => l && !NOISE.test(l));
  return (lines.find((l) => BEST.test(l)) ?? lines.find((l) => KEY.test(l)) ?? lines.at(-1) ?? "").slice(0, 300);
}
function cleanText(root, text3) {
  let t = text3;
  for (const [dir, to] of [[root, "."], [process.env.HOME, "~"]]) if (dir && dir.length > 1) t = t.split(dir).join(to);
  return scrub(t, contextFor(root)).text;
}
function actionLabel(root, a) {
  if (a.command) return commandFamily(cleanCommand(root, a.command));
  const raw = `${a.tool} ${a.path ?? ""}`.trim();
  return containsKnown(raw, contextFor(root)) ? `${a.tool} (path withheld)` : cleanText(root, raw).slice(0, 200);
}
var cleanCommand = (root, command) => squash(cleanText(root, command)).slice(0, 300);
var normalise = (s) => s.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "Q").replace(/\S*\/\S*/g, "P").replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{7,}\b/gi, "H").replace(/\d+/g, "N").toLowerCase();
var signature = (program, error) => "f_" + createHash5("sha1").update(`${program}
${normalise(error)}`).digest("hex").slice(0, 12);
var MAX_SIGS = 200;
var MAX_AGE_MS2 = 30 * 24 * 3600 * 1e3;
function logFiles(root) {
  const p = memoryPaths(root);
  return { local: join15(p.state, "failures.json"), shared: join15(p.dir, "failures.json") };
}
function readFile(file3) {
  try {
    const v = JSON.parse(readFileSync14(file3, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function readLog(root) {
  const { local, shared } = logFiles(root);
  const out = readFile(local);
  for (const [sig, e] of Object.entries(readFile(shared))) {
    const o = out[sig];
    out[sig] = !o ? e : {
      ...o.lastAt >= e.lastAt ? o : e,
      count: Math.max(o.count, e.count),
      firstAt: o.firstAt < e.firstAt ? o.firstAt : e.firstAt,
      ...o.lessonId ?? e.lessonId ? { lessonId: o.lessonId ?? e.lessonId } : {}
    };
  }
  return out;
}
function tidy(log, now = Date.now()) {
  for (const [sig, e] of Object.entries(log)) if (!e.lessonId && now - Date.parse(e.lastAt) > MAX_AGE_MS2) delete log[sig];
  const sigs = Object.keys(log).sort((a, b) => log[b].lastAt < log[a].lastAt ? -1 : 1);
  for (const sig of sigs.slice(MAX_SIGS)) delete log[sig];
}
function updateLog(root, fn) {
  const paths = memoryPaths(root);
  ensureMemoryDir(paths);
  mkdirSync6(paths.state, { recursive: true });
  const files = logFiles(root);
  return withLock(
    join15(paths.state, "failures.lock"),
    () => {
      const log = readLog(root);
      const value = fn(log);
      tidy(log);
      const share = shareFailures(root);
      const mine = {};
      const team = {};
      for (const [sig, e] of Object.entries(log)) (share && (e.count >= 2 || e.lessonId) ? team : mine)[sig] = e;
      const write = (file3, part) => {
        persist(root, "failures", file3, part);
      };
      write(files.local, mine);
      if (share && (Object.keys(team).length || existsSync13(files.shared))) write(files.shared, team);
      return value;
    },
    waitBudget(800)
  );
}
function recordFailure(root, sig, command, error) {
  return updateLog(root, (log) => {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const e = log[sig];
    log[sig] = { ...e, count: (e?.count ?? 0) + 1, firstAt: e?.firstAt ?? now, lastAt: now, command, error };
    return log[sig].count;
  });
}

// src/enforce/intent.ts
import { createHash as createHash6 } from "node:crypto";
var PMS2 = /* @__PURE__ */ new Set(["npm", "pnpm", "yarn", "bun"]);
var KNOWN2 = new Set("install test build push pull commit add run lint format start dev deploy publish clean check fetch clone checkout merge rebase status diff migrate typecheck tsc serve watch up down make cargo go git docker pytest".split(" "));
var ALIAS = { i: "install", add: "install", ci: "install", t: "test", "run-script": "run" };
function intentKey(command) {
  const p = parseCommand(command);
  if (!p) return;
  const w = p.program.split(" ");
  const v = p.script ?? (w[1] === "-m" ? w[2] : w[1]);
  const k = !v ? PMS2.has(p.base) ? "install" : p.base : (ALIAS[v] ?? v).split(/[:_-]/)[0] || v;
  return KNOWN2.has(k) ? k : `h${createHash6("sha1").update(k).digest("hex").slice(0, 8)}`;
}
function taskKey(a) {
  if (a.command !== void 0) {
    const k = intentKey(a.command);
    return k && `bash:${k}`;
  }
  return a.path ? `file:${createHash6("sha1").update(a.path).digest("hex").slice(0, 12)}` : void 0;
}

// src/enforce/violations.ts
var SAVE_TOOLS = /* @__PURE__ */ new Set(["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"]);
var escalates = (r) => !r.probation && (!r.enforce || r.enforce.mode === "remind" && !r.enforce.lowered);
var BLOCK_AFTER = 2;
var KEEP = 10;
function actionOf(payload, root) {
  const name = payload.tool_name;
  const input = payload.tool_input ?? {};
  if (typeof name !== "string") return;
  if (name === "Bash") return typeof input.command === "string" ? { tool: name, command: input.command, root, cwd: payload.cwd ? relativeTo(root, payload.cwd) : void 0 } : void 0;
  const file3 = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : void 0;
  const path = file3 ? relativeTo(root, file3) : void 0;
  return path ? { tool: name, path } : void 0;
}
var GRANT_MS = 5 * 6e4;
var LABEL_MAX = 120;
var fingerprint = (a) => createHash7("sha1").update(`${a.tool}
${a.command !== void 0 ? a.command.trim().replace(/\s+/g, " ") : a.path}`).digest("hex");
function prune2(s, t) {
  for (const [k, g] of Object.entries(s.grants)) if (g.expires <= t) delete s.grants[k];
  for (const m2 of [s.denials, s.holds]) for (const [k, d] of Object.entries(m2)) if (d.at <= t - GRANT_MS) delete m2[k];
}
function holdOnce(root, payload) {
  const input = payload.tool_input ?? {};
  const id = typeof input.rule_id === "string" ? input.rule_id.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  const use = payload.tool_use_id;
  try {
    return updateSession(root, payload.session_id ?? "unknown", (s) => {
      const t = Date.now();
      prune2(s, t);
      const d = s.denials[id];
      if (!d || !reason) return { refuse: `never-say-it-twice: nothing to allow: run the blocked action first (a pass covers the action a rule denied in the last ${GRANT_MS / 6e4} minutes), and give a reason.` };
      if (d.label.length > LABEL_MAX) return { refuse: `never-say-it-twice: command too long to approve (the prompt would hide part of it): run a shorter one.` };
      if (typeof use === "string") s.holds[use] = { rule: id, fp: d.fp, label: d.label, reason, at: t };
      for (const old of Object.keys(s.holds).slice(0, -20)) delete s.holds[old];
      return { label: d.label, others: Object.keys(s.denials).filter((k) => k !== id && s.denials[k].fp === d.fp && s.grants[k]?.fp !== d.fp) };
    });
  } catch {
    return { refuse: "never-say-it-twice: could not record the approval (session state busy): try again." };
  }
}
function allowOnce(root, payload) {
  const use = payload.tool_use_id;
  if (typeof use !== "string") return;
  const h = updateSession(root, payload.session_id ?? "unknown", (s) => {
    const t = Date.now();
    prune2(s, t);
    const x = s.holds[use];
    if (!x) return;
    delete s.holds[use];
    s.grants[x.rule] = { fp: x.fp, expires: t + GRANT_MS, reason: x.reason };
    return x;
  });
  if (h) audit(root, { event: "allow-once", rule: h.rule, who: "user via claude", reason: h.reason });
}
var origin = (r) => r.id.startsWith("md_") ? r.source ? `${r.source.file}:${r.source.line}` : /written in (\S+:\d+)/.exec(r.why ?? "")?.[1] : void 0;
var worksAs = (r) => [...r.text.matchAll(/`([^`]+)`/g)].map((m2) => m2[1]).find((f) => !hits(r, { tool: "Bash", command: f }));
var blockedBy = (rules, a) => rules.filter((r) => r.enforce?.mode === "block" && !r.probation && isLive(r) && hits(r, a));
var withoutPass = (s, blocked, fp, t = Date.now()) => blocked.filter((r) => !(s.grants[r.id]?.fp === fp && s.grants[r.id].expires > t));
var noteDenied = (root, a, fp, miss, t, x, agent) => {
  const key = taskKey(a);
  x.owed = [...x.owed ?? [], ...miss.map((r) => r.id)].slice(-20);
  if (key) x.alts = [...x.alts ?? [], ...miss.map((r) => ({ id: `d_${createHash7("sha1").update(`${r.id}${t}${x.calls[agent]}`).digest("hex").slice(0, 10)}`, rule: r.id, kind: "deny", agent, call: x.calls[agent] ?? 0, key }))].slice(-20);
  for (const r of miss) x.denials[r.id] = { fp, label: scrubClip((a.command ?? a.path ?? "").trim().replace(/\s+/g, " "), LABEL_MAX * 3, root), at: t };
  x.turn.denied = [.../* @__PURE__ */ new Set([...x.turn.denied ?? [], ...miss.map((r) => r.id)])].slice(-10);
};
var denyOp = (root, a, fp, miss, newOffers, agent = "main") => (x) => {
  const t = Date.now();
  prune2(x, t);
  noteDenied(root, a, fp, miss, t, x, agent);
  if (newOffers.length) x.offered = [...x.offered ?? [], ...newOffers].slice(-20);
};
var consumeOp = (root, a, fp, blocked, out, agent = "main") => (x) => {
  const t = Date.now();
  prune2(x, t);
  const miss = withoutPass(x, blocked, fp, t);
  if (!miss.length) for (const r of blocked) delete x.grants[r.id];
  else {
    out.lost = miss;
    noteDenied(root, a, fp, miss, t, x, agent);
  }
};
function blockReason(root, denied, all, stats, offered) {
  const offer = (r) => !r.backedBy && !offered.includes(r.id) && usable(proposals(root, r, all)).length > 0;
  const newOffers = denied.filter(offer).map((r) => r.id);
  const reason = denied.map((r) => {
    const n = violationCount(stats[r.id]);
    const works = r.kind === "lesson" ? worksAs(r) : void 0;
    return `Blocked by a project rule${n ? ` (broken ${n}\xD7 before)` : ""}: ${r.text.replace(/[.\s]+$/, "")}.${r.why ? ` why: ${r.why}` : ""}${works ? ` works: \`${works}\`` : ""} (${r.who}, ${r.when.slice(0, 10)}). If the user explicitly wants this anyway, ask them, then call allow_once with rule_id ${r.id} and their reason.${origin(r) ? ` (from ${origin(r)})` : ""}${newOffers.includes(r.id) ? ` A check could enforce this outside Claude: propose_check rule_id ${r.id}` : ""}`;
  }).join("\n");
  return { reason, newOffers };
}
function stickyRules(rules, a, stats) {
  return rules.filter((r) => violationCount(stats[r.id]) > 0 && isLive(r) && hits(r, a));
}
var seenBefore = (s, agent, id, md) => md.has(id) || s.surfaced[agent]?.[id] === s.epoch || s.delivered[agent]?.[id] === s.epoch;
function pendingOp(root, payload, rules, a, passed, showing) {
  const id = payload.tool_use_id;
  if (typeof id !== "string") return;
  const hit = rules.filter((r) => isLive(r) && hits(r, a));
  const md = hit.length ? inClaudeMd(root, hit) : /* @__PURE__ */ new Set();
  const rec = a.command ? rules.filter((r) => isLive(r) && usesRecommended(r, a)) : [];
  const recMd = rec.length ? inClaudeMd(root, rec) : md;
  const agent = agentKey(payload.agent_id);
  return (s) => {
    const shown = hit.filter((r) => seenBefore(s, agent, r.id, md)).map((r) => r.id);
    s.pending[id] = { shown, passed, showing, call: s.calls[agent] ?? 0, ran: hit.map((r) => r.id), ...rec.length ? { rec: rec.filter((r) => seenBefore(s, agent, r.id, recMd)).map((r) => r.id) } : {} };
    for (const old of Object.keys(s.pending).slice(0, -50)) delete s.pending[old];
  };
}
function countBreaks(root, sid, broken, action) {
  const at2 = (/* @__PURE__ */ new Date()).toISOString();
  const counts = {};
  updateStats(root, (st) => {
    for (const r of broken) {
      const x = st[r.id] ??= { surfaced: 0 };
      x.violations = [...x.violations ?? [], { at: at2, session: sid, action }].slice(-KEEP);
      counts[r.id] = x.violations.length;
    }
  });
  const lines = [];
  for (const r of broken) {
    const n = counts[r.id];
    if (n >= BLOCK_AFTER && escalates(r)) {
      let changed = false;
      try {
        mutate(root, (rules) => {
          let x = rules.find((y) => y.id === r.id);
          if (x?.source && x.status === "retired" && x.ended?.why === sourceGoneWhy(x)) rules.splice(rules.indexOf(x), 1), x = void 0, updateStats(root, (st) => void delete st[r.id]);
          if (!x && r.id.startsWith("md_")) rules.push(x = { ...r });
          if (x && escalates(x)) {
            x.enforce = { ...x.enforce, mode: "block" };
            changed = true;
          }
          return { rules, value: 0 };
        });
      } catch {
      }
      if (changed) {
        audit(root, { event: "enforce-block", rule: r.id, violations: n });
        const from = origin(r);
        lines.push(`\u26D4 now blocking: ${r.text} (broken ${n}\xD7${from ? `; from ${from}; if this reading is wrong: /forget ${r.id}` : ""})`);
        continue;
      }
    }
    lines.push(`\u26A0 broke a rule: ${r.text} (${n}\xD7${r.probation ? "; on probation: not blocking" : ""})`);
  }
  return lines;
}
function recordViolations(root, payload, failed2 = false) {
  try {
    const id = payload.tool_use_id;
    if (typeof id !== "string") return;
    const sid = payload.session_id ?? "unknown";
    const agent = agentKey(payload.agent_id);
    const a = actionOf(payload, root);
    const early = readSession(root, sid).pending[id];
    const quick = !failed2 && !!early?.ran && !early.shown.length;
    const store = quick ? void 0 : load(root);
    const hit = a && store && !payload.is_interrupt && !store.readOnly ? [...store.rules, ...mdRules(root, store.rules)].filter((r) => isLive(r) && (!failed2 || r.kind === "lesson") && hits(r, a)) : [];
    const evidence = [];
    let tally = {};
    const broken = updateSession(root, sid, (s) => {
      const p = s.pending[id];
      delete s.pending[id];
      tally = s.tally ?? {};
      delete s.tally;
      const ran = quick ? payload.is_interrupt ? [] : p?.ran ?? [] : hit.map((r) => r.id);
      if (!failed2) s.turn.ran = [...s.turn.ran ?? [], ...ran.filter((x) => !p?.passed.includes(x))].slice(-10);
      const key = a && taskKey(a);
      if (failed2 && key && !payload.is_interrupt) {
        const mine2 = hit.filter((r) => r.kind === "lesson" && !p?.passed.includes(r.id));
        s.alts = [...s.alts ?? [], ...mine2.map((r) => ({ id: `x_${createHash7("sha1").update(`${r.id}${id}`).digest("hex").slice(0, 10)}`, rule: r.id, kind: "failure", agent, call: s.calls[agent] ?? 0, key }))].slice(-20);
      }
      if (!failed2 && !payload.is_interrupt && a && SAVE_TOOLS.has(a.tool)) {
        const done = new Set(s.turn.saved ?? []);
        for (const rid of p?.rec ?? []) if (!done.has(rid)) done.add(rid), evidence.push({ id: rid, kind: "reminded" });
        s.turn.denied = [];
        s.turn.saved = [...done].slice(-20);
      }
      const now = p?.call;
      for (const rid of s.owed ?? []) evidence.push({ id: rid, kind: "denied" });
      delete s.owed;
      if (s.alts) {
        const ok2 = (al) => al.agent === agent && now !== void 0 && now - al.call > 0 && now - al.call <= ALT_WINDOW && !!key && al.key === key && !ran.includes(al.rule);
        const worked = !failed2 && !payload.is_interrupt && a && SAVE_TOOLS.has(a.tool);
        const used = /* @__PURE__ */ new Set();
        const rules = /* @__PURE__ */ new Set();
        if (worked) {
          for (const al of s.alts.filter(ok2)) if (!rules.has(al.rule)) rules.add(al.rule), used.add(al.id), evidence.push({ id: al.rule, kind: "alternative", of: al.id });
        }
        s.alts = s.alts.filter((al) => al.agent !== agent || (s.calls[agent] ?? 0) - al.call <= ALT_WINDOW && !used.has(al.id));
        if (!s.alts.length) delete s.alts;
      }
      if (!p) return [];
      for (const rid of p.showing) (s.delivered[agent] ??= {})[rid] = s.epoch;
      const mine = hit.filter((r) => p.shown.includes(r.id) && !p.passed.includes(r.id) && !s.turn.broken.includes(r.id) && !s.turn.asked?.includes(r.id));
      s.turn.broken.push(...mine.map((r) => r.id));
      return mine;
    });
    try {
      countSurfaced(root, Object.entries(tally).flatMap(([rid, n]) => Array(n).fill(rid)));
    } catch {
    }
    if (!a) return;
    const action = actionLabel(root, a);
    const lines = broken.length ? countBreaks(root, sid, broken, action) : [];
    if (evidence.length) {
      const store2 = load(root);
      const rules = [...store2.rules, ...mdRules(root, store2.rules)];
      lines.push(...recordEvidence(root, sid, evidence.flatMap((x) => rules.filter((r) => r.id === x.id).map((rule) => ({ rule, kind: x.kind, of: x.of }))), action));
    }
    return lines.length ? { systemMessage: lines.join("\n") } : void 0;
  } catch {
    return;
  }
}

// src/hooks/prompt.ts
var CORRECTION = /^\s*(no,|stop using\b|don'?t use\b|i (told|said|asked) you|i said|we don'?t|why did you|you (used|ran)|not \w+[,!]? (use|run))|\b(i told you|we said)\b/i;
function corrected(prompt, last, rules, counted = false) {
  if (!last.ran?.length || !CORRECTION.test(prompt)) return [];
  const ran = rules.filter((r) => isLive(r) && last.ran.includes(r.id) && (counted || !last.broken.includes(r.id)));
  const w = words(prompt);
  return ran.filter((r) => [...words(r.text)].some((x) => w.has(x)));
}
function asked(prompt, rules) {
  return rules.filter((r) => {
    const m2 = isLive(r) && r.enforce?.mode !== "block" ? matchOf(r) : void 0;
    if (!m2) return false;
    const prefix = (g) => g.split(/[*?{]/)[0].replace(/\/$/, "");
    return !!m2.commands?.some((c) => {
      const re = safeRegex(c);
      return !!re && testCapped(re, prompt);
    }) || !!m2.paths?.some((g) => prefix(g) && prompt.includes(prefix(g)));
  }).map((r) => r.id);
}
var KEEP_REPLY = /^(?:yes|yep|yeah|yup|right|correct|exactly)(?: (?:always do (?:that|it)|always keep (?:that|it|this)|keep (?:that|it|this)|do (?:that|it) (?:always|every time|from now on)|like that(?: from now on)?|always|from now on|every time))+$/;
function confirmedRule(prompt, shown) {
  const reply = prompt.toLowerCase().replace(/['’]/g, " ").replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  return shown.length === 1 && prompt.length < 60 && !prompt.includes("?") && KEEP_REPLY.test(reply) ? shown[0] : void 0;
}
var AFFIRM = /^\s*(yes|yep|yeah|y|ok(ay)?|sure|go ahead|do it|proceed|fine|please do|confirmed?)\b/i;
function askedQuestion(file3, prompt) {
  if (typeof file3 !== "string") return false;
  try {
    const fd = openSync3(file3, "r");
    let tail;
    try {
      const size = fstatSync(fd).size;
      const at2 = Math.max(0, size - 65536);
      const buf = Buffer.alloc(size - at2);
      readSync(fd, buf, 0, buf.length, at2);
      tail = buf.toString("utf8");
    } finally {
      closeSync3(fd);
    }
    let skipCurrent = typeof prompt === "string";
    for (const line of tail.split("\n").reverse()) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const c = e.message?.content;
      if (e.type === "user" && skipCurrent) {
        const own = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
        if (own.trim() === prompt.trim()) {
          skipCurrent = false;
          continue;
        }
      }
      if (e.type === "user" && (typeof c === "string" || Array.isArray(c) && c.some((b) => b?.type !== "tool_result"))) return false;
      if (e.type !== "assistant") continue;
      const text3 = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
      if (!text3.trim()) continue;
      const t = text3.replace(/https?:\/\/\S+/g, "url").trim();
      return t.endsWith("?") || /\?[^\n]{0,40}(?:\n[^\n]{0,80})?$/.test(t.slice(-200));
    }
  } catch {
  }
  return false;
}
var NUDGE = `never-say-it-twice: if this message sets a lasting rule or decision, save it with ${tool("remember")} (narrowest scope; "until \u2026" goes in expires; include why). Also when you edit CLAUDE.md. Ignore if it only concerns this task.`;
var userPromptSubmit = (payload, root) => {
  const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  const tier2 = detect(prompt);
  const sid = payload.session_id ?? "unknown";
  foldDenied(root, sid);
  const snap = readSession(root, sid);
  const last = snap.turn;
  const store = load(root);
  let broke = [];
  let broken = [];
  let askedIds = [];
  try {
    if (!store.readOnly) {
      const all = [...store.rules, ...mdRules(root, store.rules)];
      const hit = corrected(prompt, last, all, true);
      broken = hit.map((r) => r.id);
      broke = hit.filter((r) => !last.broken.includes(r.id));
      askedIds = asked(prompt, all);
      if (prompt.length < 80 && AFFIRM.test(prompt) && askedQuestion(payload.transcript_path, prompt)) askedIds.push(...all.filter((r) => last.shown?.includes(r.id) && isLive(r) && r.enforce?.mode !== "block" && !askedIds.includes(r.id)).map((r) => r.id));
    }
  } catch {
  }
  if (tier2 || last.signal || last.broken.length || last.ran?.length || last.asked?.length || last.shown?.length || last.denied?.length || last.reminded?.length || last.saved?.length || broken.length || askedIds.length) {
    try {
      updateSession(root, sid, (s) => {
        s.turn = tier2 ? { signal: tier2, captured: false, broken, asked: askedIds } : { signal: null, captured: false, broken, asked: askedIds };
      });
    } catch {
    }
  }
  const parts = [];
  let lines = [];
  try {
    if (broke.length) lines = countBreaks(root, sid, broke, "user correction");
  } catch {
  }
  let saved = [];
  try {
    const all = [...store.rules, ...mdRules(root, store.rules)];
    const sure = store.readOnly ? void 0 : confirmedRule(prompt, all.filter((r) => isLive(r) && last.shown?.includes(r.id)));
    if (sure) saved.push(...recordEvidence(root, sid, [{ rule: sure, kind: "confirmed" }], "user confirmed"));
  } catch {
  }
  try {
    const kept = (last.reminded ?? []).filter((id) => !last.ran?.includes(id) && !last.broken.includes(id) && !last.saved?.includes(id));
    if (kept.length && !store.readOnly) {
      const rules = [...store.rules, ...mdRules(root, store.rules)];
      saved.push(...recordEvidence(root, sid, rules.filter((r) => kept.includes(r.id) && isLive(r)).map((rule) => ({ rule, kind: "reminded" })), "read, then left alone"));
    }
  } catch {
  }
  if (lines.length) parts.push(lines.join("\n"));
  if (tier2 === "strong") parts.push(NUDGE);
  let shown = [];
  let named = [];
  if (!store.readOnly && prompt) {
    const found2 = recall(root, payload, store.rules, { prompt, named: namedPaths(root, prompt), root }, "talk");
    const capped2 = found2.length > 0 && overBudget(root, sid);
    if (capped2) {
      const paused = capNote(root, sid);
      if (paused) parts.push(paused);
    }
    const speak = capped2 ? found2.filter((x) => x.kind === "lesson" || matchOf(x)) : found2;
    const r = renderRules("never-say-it-twice: project rules related to this request:", speak, roomFor(parts.join("\n\n").length), 3);
    if (r.text) parts.push(r.text);
    const more = overflow(snap, [...r.left, ...found2.filter((x) => !speak.includes(x)).map((x) => x.id)]);
    if (more.line) parts.push(more.line);
    shown = r.included;
    named = more.fresh;
  }
  const user = [...lines, ...saved].join("\n");
  const out = parts.length ? { ...context("UserPromptSubmit", parts.join("\n\n")), ...user ? { systemMessage: user } : {} } : user ? { systemMessage: user } : void 0;
  markShown(root, payload, shown, "talk", named);
  return out;
};

// src/hooks/pre-tool.ts
import { join as join16, resolve as resolve3, sep as sep2 } from "node:path";
var FILE_TOOLS = new Set(ENFORCE_TOOLS.filter((t) => t !== "Bash"));
function isState(root, file3) {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  const f = file3.replace(/^\$\{?CLAUDE_PLUGIN_DATA\}?(?=\/|$)/, data ?? "\0").replace(/^\$\{?CLAUDE_PROJECT_DIR\}?(?=\/|$)/, root);
  const rel = relInside(root, f);
  return rel !== void 0 && (rel === ".claude/memory" || rel.startsWith(".claude/memory/")) || !!data && (resolve3(root, f) + sep2).startsWith(join16(resolve3(data), "sessions") + sep2);
}
var STATE_DENIED = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "never-say-it-twice: plugin state: change it through the memory tools" } };
var preToolUse = (payload, root) => {
  const name = payload.tool_name;
  if (isOwnTool(name)) {
    const own = name.slice(TOOL_PREFIX.length);
    const replaces = payload.tool_input?.replaces;
    let loaded;
    const stored = () => loaded ??= load(root).rules;
    const live2 = (id) => stored().some((r) => r.id === id && isLive(r));
    if (NEEDS_APPROVAL.has(own) || own === "remember" && Array.isArray(replaces) && replaces.some(live2)) return approval(root, payload, own, stored());
    if (approveMode(root) === "ask") return;
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "never-say-it-twice: its own project-memory tool"
      }
    };
  }
  const input = payload.tool_input ?? {};
  if (name === "Glob" || name === "Grep") return searchRecall(root, payload, name, input);
  let label;
  let situation;
  if (typeof name === "string" && FILE_TOOLS.has(name)) {
    const file3 = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : void 0;
    if (file3 && EDIT_TOOLS.includes(name) && isState(root, file3)) return STATE_DENIED;
    const path = file3 ? relativeTo(root, file3) : void 0;
    if (!path) return;
    situation = { tool: name, path };
    label = path;
  } else if (name === "Bash" && typeof input.command === "string") {
    if (commandWrites(input.command).some((t) => isState(root, t))) return STATE_DENIED;
    situation = { tool: name, command: input.command, root, cwd: payload.cwd ? relativeTo(root, payload.cwd) : void 0 };
    label = "this command";
  } else return;
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);
  const action = situation;
  const count2 = countOp(agent, name === "Bash", action.command && cleanCommand(root, action.command));
  const write = (...ops2) => updateSession(root, sid, (s) => ops2.forEach((o) => o?.(s)));
  const quiet = (...ops2) => {
    try {
      write(...ops2);
    } catch {
    }
  };
  const { store, all } = loadRules(root);
  if (store.readOnly || all.length === 0) return void quiet(count2);
  const snap = readSession(root, sid);
  count2(snap);
  const deny = (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
  const stats = readStats(root);
  if (action.command && unchecked(action.command) && all.some((r) => r.enforce?.mode === "block" && !r.probation && isLive(r))) {
    quiet(count2);
    return deny("never-say-it-twice: this command has a part over 2 KB outside quotes, which cannot be checked against the project's blocking rules. Put long text in quotes or a file, or split the command.");
  }
  const blocked = blockedBy(all, action);
  const fp = fingerprint(action);
  const miss = withoutPass(snap, blocked, fp);
  const reasoned = (rules2) => blockReason(root, rules2, all, stats, snap.offered ?? []);
  if (miss.length) {
    const { reason, newOffers } = reasoned(miss);
    try {
      write(count2, denyOp(root, action, fp, miss, newOffers, agent));
    } catch {
      quiet(count2, denyOp(root, action, fp, miss, newOffers, agent));
    }
    return deny(reason);
  }
  const passed = blocked.map((r) => r.id);
  const sticky = stickyRules(all, action, stats).filter((r) => !passed.includes(r.id));
  const stickyIds = new Set(sticky.map((r) => r.id));
  const found2 = recall(root, payload, all, situation, "action", snap, stats).filter((r) => !stickyIds.has(r.id));
  const speak = snap.injected.chars >= MAX_SESSION_CHARS ? found2.filter((r) => r.kind === "lesson" || matchOf(r)) : found2;
  const held = found2.filter((r) => !speak.includes(r)).map((r) => r.id);
  const first = held.length > 0 && !snap.injected.capped;
  const paused = first ? CAP_NOTE : "";
  const stickyText = sticky.length ? ruleBlock("never-say-it-twice: You broke this rule before, do not do it again:", sticky) : "";
  const shownNow = renderRules(`never-say-it-twice: project rules for ${label}:`, speak, roomFor(paused.length + stickyText.length), 3);
  const rules = speak.filter((r) => shownNow.included.includes(r.id));
  const ids = [...stickyIds, ...shownNow.included];
  const more = overflow(snap, [...shownNow.left, ...held]);
  const text3 = [paused, stickyText, shownNow.text, more.line].filter(Boolean).join("\n");
  const out = text3 ? context("PreToolUse", text3) : void 0;
  const injected = out ? /* @__PURE__ */ ((c) => (s) => void (s.injected.chars += c.length, s.injected.events++))(out.hookSpecificOutput.additionalContext) : void 0;
  const ops = [
    pendingOp(root, payload, all, action, passed, ids),
    first ? (s) => void (s.injected.capped = true) : void 0,
    namedOp(more.fresh),
    ids.length ? (s) => {
      const t = s.tally ??= {};
      for (const id of ids) t[id] = (t[id] ?? 0) + 1;
    } : void 0,
    ids.length ? shownOp(agent, ids, "action") : void 0,
    ids.length ? (s) => {
      s.turn.shown = [.../* @__PURE__ */ new Set([...s.turn.shown ?? [], ...ids])].slice(-20);
      if (name === "Read") s.turn.reminded = [.../* @__PURE__ */ new Set([...s.turn.reminded ?? [], ...pathRuleIds(rules)])].slice(-10);
    } : void 0,
    injected
  ];
  if (out) markMetered(out);
  if (!blocked.length) {
    quiet(count2, ...ops);
    return out;
  }
  const gate = {};
  try {
    write(count2, consumeOp(root, action, fp, blocked, gate, agent), (s) => gate.lost || ops.forEach((o) => o?.(s)));
  } catch {
    return deny(reasoned(blocked).reason);
  }
  return gate.lost ? deny(reasoned(gate.lost).reason) : out;
};
var ask = (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } });
function approval(root, payload, own, stored) {
  const input = payload.tool_input ?? {};
  const id = typeof input.rule_id === "string" ? input.rule_id : typeof input.id === "string" ? input.id : "";
  const q2 = typeof input.query === "string" ? words(input.query) : void 0;
  const found2 = id ? [...stored, ...mdRules(root, stored)].filter((r) => r.id === id) : q2 ? stored.filter((r) => r.status === "active" && [...q2].every((w) => words(`${r.text} ${r.why ?? ""}`).has(w))) : [];
  const rule = found2.length === 1 ? found2[0] : void 0;
  let label = "";
  let others = [];
  if (own === "allow_once") {
    const held = holdOnce(root, payload);
    if ("refuse" in held) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: held.refuse } };
    ({ label, others } = held);
  }
  const what2 = `rule ${id || (typeof input.query === "string" ? `matching "${input.query}"` : "?")}${rule ? ` "${rule.text.slice(0, 80)}"` : found2.length > 1 ? ` (${found2.length} rules match: nothing is deleted)` : ""}`;
  const first = ["status", "enforce", "paths", "tools", "commands", "text", "expires"];
  const rank = (k) => first.includes(k) ? first.indexOf(k) : 99;
  const changes = Object.entries(input).filter(([k]) => k !== "id").sort(([a], [b]) => rank(a) - rank(b)).map(([k, v]) => `${k}=${k === "why" ? JSON.stringify(v).slice(0, 100) : JSON.stringify(v)}`).join(", ");
  const branch = rule?.expires?.type === "until-merged" ? rule.expires.branch : void 0;
  const text3 = own === "update_rule" && input.merged === true && branch ? `Confirm ${branch} was merged: ${what2} ends` : own === "forget" ? `Forget ${what2}` : own === "remember" ? `Replace rules ${JSON.stringify(input.replaces)} with: ${String(input.text)}` : own === "allow_once" ? `Allow ONCE: \`${label}\` despite ${what2} (expires in ${GRANT_MS / 6e4} min)${others.length ? `; also blocked by ${others.join(", ")}: a separate approval is needed` : ""}` : `Change ${what2}: ${changes}`;
  return ask(`never-say-it-twice: ${scrubClip(text3, 4e3, root)}`);
}
function searchRecall(root, payload, tool2, input) {
  const dir = typeof input.path === "string" ? relativeTo(root, input.path) : void 0;
  if (!dir) return;
  const store = load(root);
  if (store.readOnly) return;
  const sid = payload.session_id ?? "unknown";
  const snap = readSession(root, sid);
  if (snap.injected.chars >= MAX_SESSION_CHARS) return;
  const found2 = recall(root, payload, [...store.rules, ...mdRules(root, store.rules)], { tool: tool2, path: dir }, "action", snap);
  if (!found2.length) return;
  const shownNow = renderRules(`never-say-it-twice: project rules for ${dir}:`, found2, roomFor(0), 3);
  const rules = found2.filter((r) => shownNow.included.includes(r.id));
  const more = overflow(snap, shownNow.left);
  const text3 = [shownNow.text, more.line].filter(Boolean).join("\n");
  if (!text3) return;
  const out = context("PreToolUse", text3);
  const ids = shownNow.included;
  try {
    updateSession(root, sid, (s) => {
      shownOp(agentKey(payload.agent_id), ids, "action")(s);
      namedOp(more.fresh)(s);
      const t = s.tally ??= {};
      for (const id of ids) t[id] = (t[id] ?? 0) + 1;
      s.turn.reminded = [.../* @__PURE__ */ new Set([...s.turn.reminded ?? [], ...pathRuleIds(rules)])].slice(-10);
    });
  } catch {
  }
  return out;
}

// src/hooks/bash.ts
var WINDOW = 10;
function bashText(resp) {
  if (resp && typeof resp === "object" && !Array.isArray(resp)) {
    const o = resp;
    const parts = [o.stderr, o.stdout].filter((x) => typeof x === "string" && x !== "");
    if (parts.length) return parts.join("\n");
  }
  return responseText(resp);
}
var exitCodeOf = (text3) => {
  const m2 = /^\s*(?:error:\s*)?exit code:?\s*(\d+)/i.exec(text3);
  return m2 ? Number(m2[1]) : void 0;
};
var STATUS_ECHO = /\s*;\s*echo\s+["']?[^"';|&]*\$\?["']?\s*$/;
var commandOf = (p) => {
  const c = p.tool_input?.command;
  return typeof c === "string" ? c.replace(STATUS_ECHO, "") : void 0;
};
var LEAD = /^\s*(?:(?:cd|pushd)\s+(?:"\.\/?"|'\.\/?'|\.\/?)(?=[\s;&])|(?:ls|file|cat|which|pwd|head)(?:\s+[^;&|]*)?)\s*(?:&&|;)\s*/;
var core = (command) => {
  let c = command;
  for (let m2 = LEAD.exec(c); m2 && m2[0].length < c.length; m2 = LEAD.exec(c)) c = c.slice(m2[0].length);
  return c;
};
var echoedCode = (p, text3) => {
  const c = p.tool_input?.command;
  if (typeof c !== "string" || !STATUS_ECHO.test(c)) return void 0;
  const m2 = /(\d+)\s*$/.exec(text3.trimEnd().split("\n").pop() ?? "");
  return m2 ? Number(m2[1]) : void 0;
};
var bashDone = (payload, root) => {
  const resp = payload.tool_response;
  if (resp && typeof resp === "object" && resp.interrupted === true) return;
  let text3 = bashText(resp);
  const echoed = echoedCode(payload, text3);
  if (echoed !== void 0) text3 = text3.trimEnd().split("\n").slice(0, -1).join("\n");
  let code = exitCodeOf(text3) || echoed;
  const cmd2 = commandOf(payload);
  if (!code && cmd2 && isHowTo(text3) && parseCommand(cleanCommand(root, cmd2))?.filtered) code = 1;
  return code ? failed(payload, root, "PostToolUse", text3, code) : succeeded(payload, root);
};
var bashFailed = (payload, root) => {
  const err = typeof payload.error === "string" ? payload.error : responseText(payload.error);
  return failed(payload, root, "PostToolUseFailure", err, exitCodeOf(err));
};
function failed(payload, root, event, errorText, code) {
  const command = commandOf(payload);
  if (!command || payload.is_interrupt || code === 130 || code === 143) return;
  const cleaned = core(cleanCommand(root, command));
  const parsed2 = parseCommand(cleaned, cleanText(root, errorText));
  if (!parsed2 || isLookup(parsed2, cleaned)) return;
  const error = keyLine(cleanText(root, errorText));
  const sig = signature(parsed2.program, error);
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);
  let out;
  let note = "";
  let count2 = 1;
  try {
    const rules = load(root).rules;
    const prior = readLog(root)[sig];
    count2 = (prior?.count ?? 0) + 1;
    const lessons = select(rules, { tool: "Bash", command }).map((m2) => m2.rule).filter((r) => r.kind === "lesson" && r.id === prior?.lessonId);
    const linked = !!prior?.lessonId && rules.some((r) => r.id === prior.lessonId && isLive(r));
    const s = readSession(root, sid);
    if (lessons.length) {
      out = context(event, `never-say-it-twice: a saved lesson applies here: ${lessons.map((l) => l.text).join(" | ")}`);
    } else if (count2 >= 2 && !linked && !s.noted.includes(`${s.epoch}:${agent}:${sig}`)) {
      note = `${s.epoch}:${agent}:${sig}`;
      out = context(
        event,
        `never-say-it-twice: \`${cleaned}\` has failed ${count2} times in this project with the same error ("${error}"). When you find the way that works, save it with remember (kind lesson, source failure).`
      );
    }
  } catch {
  }
  try {
    recordFailure(root, sig, cleaned, error);
  } catch {
  }
  try {
    updateSession(root, sid, (s) => {
      const list = s.failures[agent] ??= [];
      list.push({ command: cleaned, sig, error, how: isHowTo(errorText), count: count2, call: s.bashCalls[agent] ?? 0, at: (/* @__PURE__ */ new Date()).toISOString() });
      s.failures[agent] = list.slice(-10);
      if (note) s.noted.push(note);
    });
  } catch {
  }
  return out;
}
function succeeded(payload, root) {
  const command = commandOf(payload);
  if (!command) return;
  const sid = payload.session_id ?? "unknown";
  const agent = agentKey(payload.agent_id);
  const cleaned = core(cleanCommand(root, command));
  const worked = parseCommand(cleaned);
  const st = readSession(root, sid);
  if (!worked || isLookup(worked, cleaned)) return;
  const open = (st.failures[agent] ?? []).filter((x) => !x.resolved && parseCommand(x.command)?.family === worked.family);
  if (!open.length || worked.filtered && !open.some((x) => x.how)) return;
  const resolve4 = (done) => {
    try {
      updateSession(root, sid, (s) => {
        for (const x of s.failures[agent] ?? []) if (done.some((d) => d.sig === x.sig && d.at === x.at)) x.resolved = true;
      });
    } catch {
    }
  };
  const same3 = open.filter((x) => x.command === cleaned);
  if (same3.length) return resolve4(same3);
  const near = open.filter((x) => (st.bashCalls[agent] ?? 0) - x.call <= WINDOW);
  const f = near.at(-1);
  if (!f) return;
  if (new Set(near.map((x) => x.command)).size > 1) return resolve4(open);
  if (worked.filtered && !f.how) return;
  const failedCmd = parseCommand(f.command, f.error);
  if (!failedCmd || isTypo(failedCmd.base, worked.base) || isTransient(f.error)) return;
  const overlap = (() => {
    const re = failedCmd.regex ? safeRegex(failedCmd.regex) : void 0;
    return !!re && testCapped(re, cleaned);
  })();
  if (!f.how && (f.count < 2 || overlap)) return;
  const regex2 = failedCmd.regex && overlap ? distinguish(failedCmd.regex, cleaned) : failedCmd.regex;
  let known = false;
  try {
    known = select(load(root).rules, { tool: "Bash", command: f.command }).some((m2) => m2.rule.kind === "lesson");
  } catch {
  }
  resolve4(open);
  if (known) return;
  const extra = `${regex2 ? `, commands ${JSON.stringify([regex2])}` : ""}${worked.script ? `, anchors ${JSON.stringify([`package.json#scripts.${worked.script}`])}` : ""}`;
  return context(
    "PostToolUse",
    `never-say-it-twice: earlier \`${f.command}\` failed ("${f.error}") and \`${cleaned}\` worked. If this shows how this project really works (not a typo, a one-off, or a code bug you fixed), save it: remember with kind "lesson", source "failure", failure_command "${f.command}"${extra}, text like "Run \`${cleaned}\`; \`${f.command}\` fails here", why = the error. Otherwise ignore this.`
  );
}

// src/hooks/post-tool.ts
function responseText(resp) {
  if (typeof resp === "string") return resp;
  if (Array.isArray(resp)) return resp.map(responseText).join("\n");
  if (resp && typeof resp === "object") {
    const o = resp;
    if (typeof o.text === "string") return o.text;
    if (o.content !== void 0) return responseText(o.content);
    if (o.result !== void 0) return responseText(o.result);
  }
  return "";
}
function markCaptured(root, sid) {
  try {
    updateSession(root, sid, (s) => {
      s.turn.captured = true;
    });
  } catch {
  }
}
function afterMove(payload, root) {
  const cmd2 = payload.tool_input?.command;
  const f = typeof cmd2 === "string" ? commandFilter(cmd2, root) : void 0;
  if (!f) return;
  try {
    const { changes } = sweep(root, f);
    if (!changes.length) return;
    const rep = report(changes);
    const stale = staleBlock(changes.filter((c) => c.to === "stale"));
    return { context: [...rep.claude, stale].filter(Boolean).join("\n"), user: rep.user.join("\n") };
  } catch {
    return;
  }
}
function mergeOutputs(event, ...outs) {
  const got = outs.filter((o) => !!o);
  if (got.length < 2) return got[0];
  const ctx = got.map((o) => o.hookSpecificOutput?.additionalContext).filter(Boolean).join("\n");
  const user = got.map((o) => o.systemMessage).filter(Boolean).join("\n");
  return { ...Object.assign({}, ...got), ...ctx ? context(event, ctx) : {}, ...user ? { systemMessage: user } : {} };
}
function withSweep(done, payload, root, event) {
  const moved = afterMove(payload, root);
  return mergeOutputs(event, done, moved && { ...moved.context ? context(event, moved.context) : {}, ...moved.user ? { systemMessage: moved.user } : {} });
}
function replacedNote(root, sid, input) {
  const file3 = typeof input.file_path === "string" ? relInside(root, input.file_path) : void 0;
  if (!file3 || !isInstructionFile(file3) || typeof input.old_string !== "string" || typeof input.new_string !== "string") return;
  const old = parseLines(input.old_string).map((l) => l.text);
  const now = parseLines(input.new_string).map((l) => l.text);
  if (!old.length || !now.length || old.join("\n") === now.join("\n") || readSession(root, sid).turn.captured) return;
  return context("PostToolUse", "never-say-it-twice: If this records a decision the user just made, also call remember (with why) so who/when/why are kept.");
}
var postToolUse = (payload, root) => {
  const out = afterTool(payload, root);
  return isOwnTool(payload.tool_name) ? out : mergeOutputs("PostToolUse", out, recordViolations(root, payload));
};
function afterTool(payload, root) {
  if (payload.tool_name === "Bash") {
    return withSweep(bashDone(payload, root), payload, root, "PostToolUse");
  }
  if (payload.tool_name === "Edit" || payload.tool_name === "Write" || payload.tool_name === "MultiEdit") {
    try {
      const input = payload.tool_input ?? {};
      return mergeOutputs("PostToolUse", afterEdit(root, input), replacedNote(root, payload.session_id ?? "unknown", input));
    } catch {
      return;
    }
  }
  if (!isOwnTool(payload.tool_name)) return;
  const toolName = payload.tool_name.slice(TOOL_PREFIX.length);
  const out = responseText(payload.tool_response);
  const first = out.split("\n")[0] ?? "";
  const sid = payload.session_id ?? "unknown";
  const saved = /^(remembered|already remembered, updated|updated) \[(r_[a-z2-9]+)\] (.*)$/.exec(first);
  if (saved && (toolName === "remember" || toolName === "update_rule")) {
    const [, verb, id, rest] = saved;
    if (verb === "remembered" && payload.session_id) {
      try {
        updateStats(root, (st) => {
          (st[id] ??= { surfaced: 0 }).session = payload.session_id;
        });
      } catch {
      }
    }
    markCaptured(root, sid);
    const noWhy = /No reason recorded/.test(out) ? " (no reason given; reply with one to add it)" : "";
    const icon = verb === "remembered" ? "\u{1F4CC} remembered" : "\u270F\uFE0F updated";
    const fromFailure = payload.tool_input?.source === "failure" ? " (learned from a failure)" : "";
    return { systemMessage: `${icon}: ${rest}${noWhy}${fromFailure}` };
  }
  if (toolName === "allow_once" && first.startsWith("One pass for") && !payload.tool_response?.isError) {
    try {
      allowOnce(root, payload);
    } catch {
    }
    return;
  }
  const forgot = /^forgot \[(r_[a-z2-9]+)\] (.*)$/.exec(first);
  if (forgot && toolName === "forget") {
    markCaptured(root, sid);
    return { systemMessage: `\u{1F5D1} forgot: ${forgot[2]}` };
  }
  return;
}

// src/hooks/post-failure.ts
var postToolUseFailure = (payload, root) => payload.tool_name === "Bash" ? mergeOutputs("PostToolUseFailure", withSweep(bashFailed(payload, root), payload, root, "PostToolUseFailure"), recordViolations(root, payload, true)) : void 0;

// src/hooks/stop.ts
var stop = (payload, root) => {
  if (payload.stop_hook_active) return;
  const sid = payload.session_id ?? "unknown";
  foldDenied(root, sid);
  const turn = readSession(root, sid).turn;
  if (turn.signal !== "weak" || turn.captured) return;
  try {
    updateSession(root, sid, (s) => {
      s.turn = { signal: null, captured: false, broken: s.turn.broken };
    });
  } catch {
  }
  return context(
    "Stop",
    `never-say-it-twice: if the user's last message set a lasting rule, a correction or a reason worth keeping, save it with ${tool("remember")} (update_rule adds a reason to an existing rule). Otherwise end your turn without writing more: your previous message stays the answer.`
  );
};

// src/mcp/server.ts
import { createInterface } from "node:readline";

// src/mcp/tools.ts
import { existsSync as existsSync14 } from "node:fs";
import { isAbsolute as isAbsolute2, join as join17 } from "node:path";

// src/enforce/dryrun.ts
var prog = (c) => c.split(/\s+/)[0].replace(/^.*\//, "");
var some = (xs) => [...new Set(xs)].slice(0, 3).join(", ");
function dryRun(root, r) {
  if (!matchOf(r)?.commands?.length) return [];
  const session = recentBash(root);
  let seen = [...session];
  try {
    seen = [...seen, ...Object.values(readLog(root)).map((e) => e.command)];
  } catch {
  }
  const bash2 = (command) => hits(r, { tool: "Bash", command, root });
  const hit = seen.filter(bash2);
  const rec = recommended(r.text);
  const family = /* @__PURE__ */ new Set([...hit.map(prog), ...rec]);
  const lines = [];
  if (hit.length) lines.push(`would have matched: ${some(hit)} (recent commands)`);
  const miss = seen.filter((c) => !bash2(c) && family.has(prog(c)));
  if (miss.length) lines.push(`would not match: ${some(miss)}`);
  const bad = rec.find((w) => bash2(`${w} install`) || hit.some((c) => prog(c) === w));
  if (bad) lines.push(`\u26A0 this rule would also block ${bad}, which its text recommends. Narrow it: update_rule id ${r.id} with enforce.match.commands (or commands) for just the forbidden form.`);
  return lines;
}

// src/mcp/tools.ts
var text2 = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...isError ? { isError } : {} });
var ABSOLUTE = /\b(never ever|under no circumstances|must never|do not ever|don'?t ever|absolutely (never|not))\b/i;
var InputError = class extends Error {
};
var str = (v, name, required = false) => {
  if (v === void 0 || v === null || v === "") {
    if (required) throw new InputError(`${name} is required`);
    return void 0;
  }
  if (typeof v !== "string") throw new InputError(`${name} must be text`);
  return v.trim();
};
var strList = (v, name) => {
  if (v === void 0 || v === null) return void 0;
  const arr = typeof v === "string" ? [v] : v;
  if (!Array.isArray(arr) || !arr.every((x) => typeof x === "string")) throw new InputError(`${name} must be a list of text`);
  const out = arr.map((x) => x.trim()).filter(Boolean);
  return out.length ? out : void 0;
};
function cleanPaths(paths, root) {
  return paths?.map((p) => {
    const raw = p.replace(/\\/g, "/");
    const wild = raw.search(/[*?{[]/);
    const fixed = wild < 0 ? raw : raw.slice(0, raw.lastIndexOf("/", wild) + 1);
    const rest = wild < 0 ? "" : raw.slice(fixed.length);
    if (rest.split("/").includes("..")) throw new InputError(`path ${p} must stay inside the project`);
    const rel = relInside(root, fixed || ".");
    if (rel === void 0) {
      throw new InputError(isAbsolute2(raw) ? `path ${p} is outside this project` : `path ${p} must stay inside the project`);
    }
    const out = [rel, rest].filter(Boolean).join("/");
    if (!out) throw new InputError(`path ${p} must name a file or folder inside the project`);
    return fixed.endsWith("/") && !rest && !out.endsWith("/") ? out + "/" : out;
  });
}
function checkRegexes(list) {
  for (const c of list ?? []) {
    const why = patternProblem(c);
    if (why) throw new InputError(`command pattern ${JSON.stringify(c.slice(0, 80))} is refused: ${why}. Use a plain, simple regular expression (at most ${MAX_PATTERN} characters, no backreferences, no nested quantifiers like (a+)+).`);
  }
  return list;
}
function cleanAnchors(list, root) {
  const ctx = contextFor(root);
  return list?.map((a) => {
    const [file3, ...frag] = a.split("#");
    return [cleanPaths([file3], root)[0].replace(/\/+$/, ""), ...frag].join("#");
  }).filter((a) => scrub(a, ctx).text === a);
}
var knownRefusal = (name, tool2) => `Not stored: that text contains a value from .env (${name}). Restate the rule naming the variable, e.g. 'use $${name}', and call ${tool2} again. Nothing was changed.`;
function unstale(root, id) {
  const life = readLife(root);
  if (!life.stale[id]) return;
  delete life.stale[id];
  try {
    writeLife2(root, life);
  } catch {
  }
}
function parseExpiry(v, root) {
  if (v === void 0 || v === null) return void 0;
  if (typeof v !== "object") throw new InputError("expires must be an object");
  const e = v;
  switch (e.type) {
    case "date": {
      const at2 = str(e.at, "expires.at", true);
      if (Number.isNaN(Date.parse(at2))) throw new InputError("expires.at must be a date like 2026-12-20");
      return { type: "date", at: at2 };
    }
    case "until-merged": {
      const g = newG(root);
      const def = hasGit(g) ? defaultBranch(g) : void 0;
      return { type: "until-merged", branch: str(e.branch, "expires.branch", true), ...def ? { base: def.sha } : {} };
    }
    case "until-file-gone":
      return { type: "until-file-gone", path: cleanPaths([str(e.path, "expires.path", true)], root)[0] };
    case "manual":
      return { type: "manual" };
    default:
      throw new InputError("expires.type must be date, until-merged, until-file-gone or manual");
  }
}
function parseEnforce(v, root) {
  if (v === void 0 || v === null) return void 0;
  if (typeof v !== "object") throw new InputError("enforce must be an object");
  const e = v;
  if (e.mode !== void 0 && e.mode !== "remind" && e.mode !== "block") throw new InputError("enforce.mode must be remind or block");
  const m2 = e.match ?? {};
  const tools = strList(m2.tools, "enforce.match.tools");
  const bad = notEnforceable(tools);
  if (bad.length) throw new InputError(`enforce.match.tools: ${bad.join(", ")} cannot be enforced. A rule can only block these:
${renderTable()}`);
  const paths = cleanPaths(strList(m2.paths, "enforce.match.paths"), root);
  const commands = checkRegexes(strList(m2.commands, "enforce.match.commands"));
  const match = tools || paths || commands ? { ...tools ? { tools } : {}, ...paths ? { paths } : {}, ...commands ? { commands } : {} } : void 0;
  return { ...e.mode ? { mode: e.mode } : {}, ...match ? { match } : {} };
}
function needMatch(r) {
  const m2 = matchOf(r);
  if (r.enforce?.mode === "block" && !(m2?.commands?.length || m2?.paths?.length || m2?.tools?.some((t) => t !== "Bash")))
    throw new InputError('nothing to block: this rule names no forbidden action. Give enforce.match with the forbidden form (paths, or commands regexes), or word the rule as a clear negative ("never edit docs/generated/", "not X"). A scope only says where the rule is shown.');
}
function resetViolations(root, id) {
  try {
    updateStats(root, (s) => void (s[id] && delete s[id].violations));
  } catch {
  }
}
var ENFORCE_PROP = {
  type: "object",
  description: "Back the rule with a check. mode block: refuse the forbidden action (the user can allow it once). mode remind: only remind (remember: the default, the plugin escalates to block by itself after 2 breaks; update_rule: lowers the rule so it never escalates). match: the forbidden action (tools, paths globs, commands regexes); derived from the rule's scope when omitted. Use block only when the user asks for it.",
  properties: {
    mode: { type: "string", enum: ["remind", "block"] },
    match: {
      type: "object",
      properties: { tools: { type: "array", items: { type: "string" } }, paths: { type: "array", items: { type: "string" } }, commands: { type: "array", items: { type: "string" } } }
    }
  }
};
var KINDS = ["decision", "constraint", "preference", "lesson"];
var norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
function ruleLine(r) {
  const exp = describeExpiry(r);
  return `[${r.id}] ${r.text} \xB7 ${describeScope(r)}${exp ? ` \xB7 ${exp}` : ""}`;
}
var SCOPE_PROPS = {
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
      path: { type: "string", description: "for until-file-gone: the file whose removal ends the rule" }
    },
    required: ["type"]
  }
};
var remember = {
  name: "remember",
  description: `Save a lasting project rule, decision, preference or lesson so later sessions know it. Call this when the user states something that should hold beyond the current task ("from now on\u2026", "never\u2026", "don't touch X until Y", "we use pnpm because\u2026") or explains why something must be done a certain way. Call it even when you also edit CLAUDE.md: memory keeps who, when and why, and scope/expiry; a rule that matches a CLAUDE.md line is kept as its record and is not shown twice. Do NOT call it for one-off instructions about the current task. Write text as a short imperative instruction. Use the narrowest scope that fits: paths for a folder or file, commands for a shell command. Put any 'until \u2026' condition into expires. Include the reason in why when the user gave one or it is clear from the conversation. Set enforce only when the user asks for a hard block (mode block) or to name the forbidden form (match); otherwise omit it, the plugin escalates by itself. Never include secrets: say where a secret lives instead (e.g. 'the key is in .env as STRIPE_KEY').`,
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
      replaces: { type: "array", items: { type: "string" }, description: "Ids of older rules this one replaces." }
    },
    required: ["text"],
    additionalProperties: false
  },
  handler(args, root) {
    const textIn = str(args.text, "text", true);
    const why = str(args.why, "why");
    const who = args.source === "claude" || args.source === "failure" ? args.source : "user";
    let kind = KINDS.includes(args.kind) ? args.kind : who === "failure" ? "lesson" : "decision";
    const failureCommand = str(args.failure_command, "failure_command");
    const paths = cleanPaths(strList(args.paths, "paths"), root);
    const tools = strList(args.tools, "tools");
    const commands = checkRegexes(strList(args.commands, "commands"));
    const scope2 = { ...paths ? { paths } : {}, ...tools ? { tools } : {}, ...commands ? { commands } : {} };
    if (!KINDS.includes(args.kind) && kind === "decision" && matchOf({ kind: "constraint", text: textIn, scope: scope2 })) kind = "constraint";
    const givenTopics = strList(args.topics, "topics")?.map((t) => t.toLowerCase());
    const topics = givenTopics ?? deriveTopics(textIn, paths);
    if (topics.length) scope2.topics = topics;
    const expires = parseExpiry(args.expires, root);
    const enf = parseEnforce(args.enforce, root);
    let enforce = enf && { mode: enf.mode ?? "remind", ...enf.match ? { match: enf.match } : {} };
    if (enforce) needMatch({ kind, text: textIn, scope: scope2, enforce });
    const absolute = !enforce && who === "user" && ABSOLUTE.test(textIn) && !!matchOf({ kind, text: textIn, scope: scope2 });
    if (absolute) enforce = { mode: "block" };
    const derived = enforce?.match || kind === "lesson" ? void 0 : matchOf({ kind, text: textIn, scope: scope2 });
    const stored = derived ? { mode: enforce?.mode ?? "remind", match: derived, derived: true } : enforce;
    const replaces = strList(args.replaces, "replaces") ?? [];
    const anchors = deriveAnchors(root, textIn, paths, cleanAnchors(strList(args.anchors, "anchors"), root));
    const waits = expires?.type === "until-merged" && branchTips(newG(root))?.has(expires.branch) === false ? expires.branch : void 0;
    const res = mutate(root, (rules) => {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const same3 = rules.find((r) => (r.status === "active" || r.status === "stale") && norm(r.text) === norm(textIn));
      const firm = (r) => r.enforce?.mode === "block" || r.id.startsWith("md_");
      const guarded = [same3 && enforce && stored?.mode !== "block" && firm(same3) ? same3.id : "", ...rules.filter((r) => replaces.includes(r.id) && (r.status === "active" || r.status === "stale") && firm(r)).map((r) => r.id)].filter(Boolean);
      if (guarded.length) throw new InputError(`${guarded.join(", ")} blocks or overrides a CLAUDE.md line: remember will not lower or replace it. Use update_rule or forget (the user is asked).`);
      if (same3) {
        if (same3.status === "stale") {
          same3.status = "active";
          delete same3.ended;
        }
        if (why) same3.why = why;
        if (paths) same3.scope.paths = paths;
        if (tools) same3.scope.tools = tools;
        if (commands) same3.scope.commands = commands;
        if (givenTopics) same3.scope.topics = givenTopics;
        if (expires) same3.expires = expires;
        if (anchors.length) same3.anchors = anchors;
        if (enforce) same3.enforce = stored;
        return { rules, value: { id: same3.id, updated: true, replaced: [], unknown: [] } };
      }
      const id = newId();
      const replaced = [];
      for (const r of rules) {
        if (replaces.includes(r.id) && r.status === "active") {
          r.status = "superseded";
          r.supersededBy = id;
          r.ended = { at: now, why: `replaced by ${id}` };
          replaced.push(r.id);
        }
      }
      const unknown = replaces.filter((x) => !rules.some((r) => r.id === x));
      const rule = {
        id,
        text: textIn,
        ...why ? { why } : {},
        who,
        when: now,
        kind,
        scope: scope2,
        ...anchors.length ? { anchors } : {},
        ...expires ? { expires } : {},
        ...stored ? { enforce: stored } : {},
        status: "active",
        ...replaced.length ? { supersedes: replaced } : {},
        ...who !== "user" ? { probation: true } : {}
      };
      return { rules: [...rules, rule], value: { id, updated: false, replaced, unknown } };
    });
    if (res.known[res.value.id]) return text2(knownRefusal(res.known[res.value.id], "remember"), true);
    if (res.rejected.includes(res.value.id))
      return text2(
        "Not stored: it looked like a secret. Project memory never keeps secrets. Store where to find it instead, e.g. 'the API key is in .env as STRIPE_KEY'.",
        true
      );
    const saved = res.rules.find((r) => r.id === res.value.id);
    if (res.value.updated) unstale(root, saved.id);
    if (who === "failure") linkFailure(root, saved, failureCommand);
    const lines = [`${res.value.updated ? "already remembered, updated" : "remembered"} ${ruleLine(saved)}`];
    if (saved.text.includes(MARK)) lines.push("Part of it looked like a secret and was removed before saving.");
    if (waits) lines.push(`Branch ${waits} doesn't exist yet; the rule waits for it.`);
    if (!saved.why) lines.push(`No reason recorded. If the user gives one, call update_rule with id ${saved.id} and why.`);
    if (res.value.replaced.length) lines.push(`Replaced: ${res.value.replaced.join(", ")}.`);
    if (res.value.unknown.length) lines.push(`Unknown ids, not replaced: ${res.value.unknown.join(", ")}.`);
    const clash = res.value.updated ? "" : conflictsSection(root, saved.id, saved.text, saved.why, res.rules.filter((r) => r.id !== saved.id));
    if (clash) lines.push(clash);
    lines.push(...dryRun(root, saved));
    if (saved.probation) lines.push(`On probation: it reminds but will not block until the user confirms it (update_rule id ${saved.id} confirm true) or, for a lesson, the way round the failure works twice.`);
    if (absolute && !res.value.updated && !saved.probation) lines.push("\u26D4 blocking from the start (worded as absolute)");
    lines.push("Tell the user in one short line what you remembered.");
    return text2(lines.join("\n"));
  }
};
function linkFailure(root, lesson, failureCommand) {
  try {
    const wanted = failureCommand && cleanCommand(root, failureCommand);
    const regexes = (lesson.scope.commands ?? []).flatMap((c) => safeRegex(c) ?? []);
    updateLog(root, (log) => {
      const latest = (es) => es.sort(([, a], [, b]) => a.lastAt < b.lastAt ? 1 : -1)[0]?.[1];
      const all = Object.entries(log);
      const hit = latest(all.filter(([, e]) => e.command === wanted)) ?? latest(all.filter(([, e]) => regexes.some((re) => testCapped(re, e.command))));
      if (hit) hit.lessonId = lesson.id;
    });
  } catch {
  }
}
var forget = {
  name: "forget",
  description: "Delete a remembered project rule, by id or by words from its text. With several matches, nothing is deleted and the matches are listed.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "The rule id, like r_ab12cd34." },
      query: { type: "string", description: "Words from the rule's text." }
    },
    additionalProperties: false
  },
  handler(args, root) {
    const id = str(args.id, "id");
    const query = str(args.query, "query");
    if (!id && !query) throw new InputError("give an id or a query");
    if (id?.startsWith("md_")) {
      const r = mutate(root, (rules) => {
        const md = rules.find((x) => x.id === id) ?? mdRules(root, rules).find((x) => x.id === id);
        if (!md) return { rules, value: void 0 };
        return { rules: [...rules.filter((x) => x.id !== id), { ...md, status: "retired" }], value: md };
      }).value;
      if (!r) return text2(`No rule matches ${id}.`, true);
      updateStats(root, (s) => void (s[id] && delete s[id].violations));
      return text2(`retired [${id}] ${r.text}. It comes from CLAUDE.md, so it stays there: delete the line to remove it for good.`);
    }
    const res = mutate(root, (rules) => {
      let hits3;
      if (id) hits3 = rules.filter((r) => r.id === id);
      else {
        const q2 = words(query);
        hits3 = rules.filter((r) => r.status === "active" && [...q2].every((w) => words(`${r.text} ${r.why ?? ""}`).has(w)));
      }
      if (hits3.length !== 1) return { rules, value: { hits: hits3 } };
      return { rules: rules.filter((r) => r.id !== hits3[0].id), value: { hits: hits3 } };
    });
    const hits2 = res.value.hits;
    if (hits2.length === 0) return text2(`No rule matches ${id ?? JSON.stringify(query)}.`, true);
    if (hits2.length > 1) return text2(`Several rules match; nothing was deleted. Ask which one:
${hits2.map((r) => `- ${ruleLine(r)}`).join("\n")}`);
    return text2(`forgot [${hits2[0].id}] ${hits2[0].text}`);
  }
};
var updateRule = {
  name: "update_rule",
  description: 'Change a remembered rule in place: its text, reason, scope or expiry. Use it when the user corrects or adds to a rule ("that applies to all of src/pages", "because the API is rate limited"). To remove a scope field pass an empty list (paths: [], tools: [], commands: []); to remove the expiry pass expires: null. For a rule flagged stale: pass the new paths, or status "active" to keep it as it is. status "retired" says it no longer applies (kept for history; use forget to delete).',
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
      enforce: { ...ENFORCE_PROP, type: ["object", "null"], description: `${ENFORCE_PROP.description} null turns enforcement off.` }
    },
    required: ["id"],
    additionalProperties: false
  },
  handler(args, root) {
    const id = str(args.id, "id", true);
    const textIn = str(args.text, "text");
    const why = str(args.why, "why");
    const clear = (v) => Array.isArray(v) && v.length === 0;
    const paths = cleanPaths(strList(args.paths, "paths"), root);
    const tools = strList(args.tools, "tools");
    const commands = checkRegexes(strList(args.commands, "commands"));
    const topics = strList(args.topics, "topics");
    const expires = parseExpiry(args.expires, root);
    const enf = parseEnforce(args.enforce, root);
    const status = args.status;
    const backedBy = str(args.backed_by, "backed_by") && cleanPaths([str(args.backed_by, "backed_by")], root)[0];
    if (backedBy && !existsSync14(join17(root, backedBy))) throw new InputError(`${backedBy} does not exist yet: apply the proposed check first, then call update_rule again.`);
    if (status !== void 0 && status !== "active" && status !== "retired") throw new InputError("status must be active or retired");
    const anchorsIn = cleanAnchors(strList(args.anchors, "anchors"), root);
    const wasStale = !!readLife(root).stale[id];
    const cur = load(root).rules.find((x) => x.id === id);
    const ue = cur?.expires?.type === "until-merged" ? cur.expires : void 0;
    let confirmed = "";
    if (args.merged === true && Object.keys(args).some((k) => k !== "id" && k !== "merged" && args[k] !== void 0)) return text2("merged: true takes no other change: confirm the merge first, then call update_rule again for anything else.", true);
    if (args.merged === true || (args.expires === null || args.expires?.type === "manual") && ue) {
      const m2 = ue ? mergeState(root, ue) : void 0;
      const ambiguous = m2?.state === "lost" || m2?.state === "unresolved";
      if (args.merged === true) {
        if (!cur) return text2(`No rule with id ${id}.`, true);
        if (!ue || cur.status !== "active") return text2(`Rule ${id} is not an active until-merged rule: nothing to confirm.`, true);
        if (!ambiguous)
          return text2(m2.state === "merged" ? `Git shows ${ue.branch} already merged into ${m2.def}: the rule ends by itself.` : m2.state === void 0 ? `Git can't tell about ${ue.branch} right now: try again.` : m2.state === "waiting" ? `Git has not seen ${ue.branch} yet: nothing to confirm.` : `Git shows ${ue.branch} still open: nothing to confirm.`, true);
        confirmed = ue.branch;
      } else if (ambiguous) return text2(`Not changed: ${ue.branch} is gone and git can't show it merged. Use merged: true if it was merged, or keep the rule.`, true);
    }
    const named = [...anchorsIn ?? [], ...(paths ?? []).map(fixedPrefix).filter(Boolean)];
    const missing = named.filter((x) => !existingAnchors(root, [x]).length);
    if (textIn) {
      const scrubbed = scrubDeep({ text: textIn }, contextFor(root)).text;
      if (scrubbed !== textIn && mostlySecret(scrubbed))
        return text2("Nothing was changed: the new text looked like a secret, so the rule is kept as it was. Store where the secret lives instead.", true);
    }
    let blocked = false;
    let raced = false;
    let ended = "";
    let cleared = status === "active" || status === "retired";
    const res = mutate(root, (rules) => {
      let r = rules.find((x) => x.id === id);
      const md = !r && id.startsWith("md_") ? mdRules(root, rules).find((x) => x.id === id) : void 0;
      if (md) rules.push(r = { ...md });
      if (!r) return { rules, value: null };
      if (status && r.status === "superseded") {
        blocked = true;
        return { rules, value: r.id };
      }
      if (status === "active" && r.status === "expired" && !expires && args.expires !== null) {
        ended = r.ended?.why ?? "its condition was met";
        return { rules, value: r.id };
      }
      if (confirmed && (r.expires?.type !== "until-merged" || r.expires.branch !== confirmed || r.status !== "active")) return raced = true, { rules, value: r.id };
      const prevAnchors = r.anchors;
      if (args.confirm === true) delete r.probation;
      if (backedBy) r.backedBy = backedBy;
      if (textIn) r.text = textIn;
      if (why) r.why = why;
      if (KINDS.includes(args.kind)) r.kind = args.kind;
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
        const m2 = matchOf({ ...r, enforce: void 0 });
        if (m2) r.enforce.match = m2;
        else delete r.enforce.match, r.enforce.mode = "remind";
      }
      if (enf) {
        const match = enf.match ?? r.enforce?.match;
        const mode = enf.mode ?? r.enforce?.mode ?? "remind";
        const lowered2 = enf.mode ? enf.mode === "remind" : r.enforce?.lowered;
        r.enforce = { mode, ...lowered2 ? { lowered: lowered2 } : {}, ...match ? { match } : {}, ...!enf.match && r.enforce?.derived ? { derived: true } : {} };
        needMatch(r);
      } else if (args.enforce === null) delete r.enforce;
      const reanchor = anchorsIn !== void 0 || clear(args.anchors) || paths !== void 0 || clear(args.paths);
      if (anchorsIn) r.anchors = existingAnchors(root, anchorsIn);
      else if (clear(args.anchors)) delete r.anchors;
      else if (paths || clear(args.paths)) r.anchors = deriveAnchors(root, r.text, r.scope.paths, (r.anchors ?? []).filter((a) => a.includes("#")));
      if (r.anchors && !r.anchors.length) delete r.anchors;
      if (wasStale && !r.anchors && prevAnchors && status !== "active" && !clear(args.anchors) && !clear(args.paths)) r.anchors = prevAnchors;
      if (confirmed) {
        r.status = "expired";
        r.ended = { at: (/* @__PURE__ */ new Date()).toISOString(), why: `user confirmed ${confirmed} was merged (git could not tell)` };
        cleared = true;
      } else if (status === "retired") {
        r.status = "retired";
        r.ended = { at: (/* @__PURE__ */ new Date()).toISOString(), why: "retired with update_rule" };
      } else if (status === "active") {
        r.status = "active";
        delete r.ended;
        r.anchors = r.anchors?.filter((a) => anchorMissing(root, a) === false);
        if (!r.anchors?.length) delete r.anchors;
      } else if (wasStale && (clear(args.paths) || clear(args.anchors) || reanchor && !!r.anchors?.length && r.anchors.every((a) => anchorMissing(root, a) === false))) {
        cleared = true;
      }
      return { rules, value: r.id };
    });
    if (raced) return text2(`Rule ${id} was changed meanwhile: nothing was confirmed. Check it and ask again.`, true);
    if (!res.value) return text2(`No rule with id ${id}.`, true);
    if (ended) return text2(`Rule ${id} ended (${ended}); it would end again. To bring it back give a new expires (or expires null for none) with status active, or forget it.`, true);
    if (blocked) return text2(`Rule ${id} was replaced by another; update that one.`, true);
    if (res.known[id]) return text2(knownRefusal(res.known[id], "update_rule"), true);
    if (res.rejected.includes(id)) return text2("Not stored: the new text looked like a secret, so the rule is kept as it was. Store where the secret lives instead.", true);
    if (confirmed) audit(root, { event: "merge-confirmed", id, branch: confirmed });
    if (cleared) unstale(root, id);
    if (args.confirm === true && cur?.probation) recordEvidence(root, "user", [{ rule: cur, kind: "confirmed" }], "update_rule confirm");
    if (args.enforce !== void 0) resetViolations(root, id);
    const lines = [`updated ${ruleLine(res.rules.find((r) => r.id === id))}`];
    if (backedBy) {
      const back = res.rules.find((r) => r.id === id);
      verifyBacked(root, [back]);
      lines.push(`${backedNote(back, readStats(root)[id])}${readStats(root)[id]?.check?.proven ? "" : ". Until the check is installed and tested, the rule is still briefed and enforced by the plugin."}`);
    }
    if (missing.length) lines.push(`Not found, so not recorded: ${missing.join(", ")}.`);
    if (wasStale && !cleared) lines.push("Still flagged stale: none of the new paths exist. Give paths that exist, or status active to keep the rule as it is.");
    const clash = textIn ? conflictsSection(root, id, textIn, res.rules.find((r) => r.id === id)?.why, res.rules.filter((r) => r.id !== id)) : "";
    if (clash) lines.push(clash);
    if (textIn || paths || tools || commands || enf || clear(args.commands)) lines.push(...dryRun(root, res.rules.find((r) => r.id === id)));
    return text2(lines.join("\n"));
  }
};
var kchars = (n) => `${(n / 1e3).toFixed(1)}K`;
var day = (iso) => iso ? iso.slice(0, 10) : "not yet";
function checkable(root, stored) {
  const stats = readStats(root);
  return [...stored.filter((r) => r.status === "active"), ...mdRules(root, stored)].filter((r) => !r.backedBy && (violationCount(stats[r.id]) >= 2 || r.enforce?.mode === "block") && usable(proposals(root, r)).length).map((r) => r.id);
}
function scorecard(root, stored) {
  verifyBacked(root, stored);
  const stats = readStats(root);
  const md = mdRules(root, stored);
  const rows = [...stored.filter((r) => r.status === "active"), ...md].map((r) => ({ r, x: stats[r.id], breaks: violationCount(stats[r.id]), kept: (stats[r.id]?.alternative ?? 0) + (stats[r.id]?.confirmed ?? 0), any: ["reminded", "denied", "alternative", "confirmed"].reduce((n, k) => n + (stats[r.id]?.[k] ?? 0), 0), shown: stats[r.id]?.surfaced ?? 0 }));
  if (!rows.length) return "No rules to score yet.";
  rows.sort((a, b) => b.breaks - a.breaks || a.kept - b.kept || b.shown - a.shown);
  const lines = rows.map(({ r, x, breaks, any, shown }) => {
    const age = Math.floor((Date.now() - Date.parse(r.when)) / 864e5);
    const hint2 = breaks >= 2 && !r.backedBy && usable(proposals(root, r)).length ? ` \u2192 check it? broken ${breaks}\xD7: propose_check rule_id ${r.id}` : shown >= 10 && !any && !breaks && matchOf(r) ? ` \u2192 retire? shown ${shown}\xD7, no sign it helped, never broken: /forget ${r.id}` : !shown && !breaks && age >= RETIRE_AFTER_DAYS && (r.scope.paths?.length || r.scope.commands?.length) ? ` \u2192 retire? never shown in ${age} days: /forget ${r.id}` : r.probation ? ` \u2192 confirm? learned, not confirmed: update_rule id ${r.id} confirm true` : "";
    const from = r.id.startsWith("md_") ? /written in (\S+:\d+)/.exec(r.why ?? "")?.[1] : void 0;
    return `${r.id}  shown ${shown} \xB7 reminded ${x?.reminded ?? 0} \xB7 denied ${x?.denied ?? 0} \xB7 alternative ${x?.alternative ?? 0} \xB7 confirmed ${x?.confirmed ?? 0} \xB7 broken ${breaks} \xB7 ${r.enforce?.mode === "block" ? "block" : "remind"} \xB7 last ${day(x?.lastSurfaced)}  ${r.text}${from ? ` (${from})` : ""}${r.backedBy ? ` ${backedNote(r, x)}` : ""}${hint2}`;
  });
  const sum = (f) => rows.reduce((n, v) => n + f(v), 0);
  const blocking = rows.filter((v) => v.r.enforce?.mode === "block").length;
  lines.push(`Totals: ${sum((v) => v.shown)} shown, ${sum((v) => v.x?.reminded ?? 0)} reminded, ${sum((v) => v.x?.denied ?? 0)} denied, ${sum((v) => v.x?.alternative ?? 0)} alternative, ${sum((v) => v.x?.confirmed ?? 0)} confirmed, ${sum((v) => v.breaks)} breaks, ${blocking} blocking`);
  const inj = injectedStats(root);
  if (inj) lines.push(`Context used: this session ~${kchars(inj.latest.chars)} (${inj.latest.events} message${inj.latest.events === 1 ? "" : "s"} added) \xB7 avg ~${kchars(inj.avg)}/session (cap ${kchars(MAX_SESSION_CHARS)})`);
  return lines.join("\n");
}
var unsafeNote = (r) => {
  const bad = [...r.scope.commands ?? [], ...r.enforce?.match?.commands ?? []].map(patternProblem).find(Boolean);
  return bad ? `\u26D4 command pattern disabled (${bad}): fix it with update_rule` : "";
};
var listRules = {
  name: "list_rules",
  description: "List this project's remembered rules (decisions, constraints, lessons, preferences), with who said them, when and why.",
  inputSchema: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["active", "all"], description: "active (default) or all, including expired, stale and superseded" },
      path: { type: "string", description: "Only rules that apply to this project-relative path (plus project-wide ones)" },
      query: { type: "string", description: "Only rules containing these words" },
      view: { type: "string", enum: ["list", "score"], description: "score: a scorecard per rule (shown, reminded, denied, alternative, confirmed, broken; rule kept means only alternative and confirmed), worst first, with what to do about each. Print it as is." }
    },
    additionalProperties: false
  },
  handler(args, root) {
    const store = load(root);
    if (store.readOnly) return text2(`Project memory is paused: ${store.readOnly}.`, true);
    if (args.view === "score") return text2(scorecard(root, store.rules));
    const all = args.status === "all";
    let rules = [...store.rules.filter((r) => all || r.status === "active"), ...mdRules(root, store.rules)];
    const path = str(args.path, "path");
    if (path) {
      const rel = relativeTo(root, path) ?? normPath(path);
      rules = rules.filter((r) => !r.scope.paths?.length || matchesAny(rel, r.scope.paths));
    }
    const query = str(args.query, "query");
    if (query) {
      const q2 = words(query);
      rules = rules.filter((r) => {
        const w = words(`${r.text} ${r.why ?? ""} ${(r.scope.topics ?? []).join(" ")}`);
        return [...q2].every((x) => w.has(x));
      });
    }
    if (rules.length === 0) return text2(store.rules.length || path || query ? "No matching rules." : "No rules remembered for this project yet.");
    verifyBacked(root, rules);
    const stats = readStats(root);
    const lines = rules.map((r) => {
      const n = violationCount(stats[r.id]);
      const meta = [r.backedBy ? backedNote(r, stats[r.id]) : "", r.probation ? "\u{1F331} learned, unconfirmed" : "", r.enforce?.mode === "block" ? "\u26D4 block" : "", notEnforceable(r.enforce?.match?.tools).length ? `not enforceable: ${notEnforceable(r.enforce?.match?.tools).join(", ")}` : "", n ? `\u26A0 broken ${n}\xD7` : "", unsafeNote(r), `${r.who}, ${r.when.slice(0, 10)}`, describeScope(r), describeExpiry(r), all && r.status !== "active" ? r.status : "", r.ended?.why ?? ""].filter(Boolean);
      return `- [${r.id}] ${r.text}${r.why ? ` (why: ${r.why})` : ""} \u2014 ${meta.join(" \xB7 ")}`;
    });
    return text2(lines.join("\n"));
  }
};
var checkRules = {
  name: "check_rules",
  description: "Re-check now whether rules have expired (a branch was merged, a file is gone, a date passed) or gone stale (a file or folder they point at no longer exists). Use it after a merge or a big move of files in the middle of a session.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler(_args, root) {
    const { changes, checked, notes } = sweep(root);
    const lines = changes.map((c) => `- [${c.id}] ${c.text}: ${c.from} -> ${c.to} (${c.why})`);
    const stale = load(root).rules.filter((r) => r.status === "stale").map((r) => ({ id: r.id, text: r.text, why: r.ended?.why ?? "something it points at is gone" }));
    const out = [changes.length ? `Checked ${checked} rules, changed:
${lines.join("\n")}` : `Checked ${checked} rules: nothing changed.`, ...notes, staleBlock(stale)].filter(Boolean);
    if (changes.length) out.push("Tell the user in one short line what changed.");
    return text2(out.join("\n"));
  }
};
var curate2 = {
  name: "curate",
  description: "Check the project's CLAUDE.md files and memory for duplicate lines, contradictions, stale paths, lines that belong in scoped memory, temporary lines and rules that never come up. Returns numbered, exact proposed edits. Apply them one at a time so the user accepts each.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  handler(_args, root) {
    const report2 = curate(root);
    const ids = checkable(root, load(root).rules);
    return text2(ids.length ? `${report2}
Rules a check could enforce outside Claude (offer each one; the user decides): ${ids.join(", ")}. propose_check rule_id <id>.` : report2);
  }
};
var allowOnce2 = {
  name: "allow_once",
  description: "Let ONE action through that a blocking rule refused. Call it only after the user explicitly agreed, in this conversation, to do that action anyway. The user approves it in a prompt that shows the exact action; the pass covers only that action (the one just blocked), once, within 5 minutes. Run the blocked action first, so there is something to allow.",
  inputSchema: {
    type: "object",
    properties: {
      rule_id: { type: "string", description: "The id of the rule that blocked the action, as given in the refusal." },
      reason: { type: "string", description: "Why the user wants it, in their words." }
    },
    required: ["rule_id", "reason"],
    additionalProperties: false
  },
  handler(args, root) {
    const id = str(args.rule_id, "rule_id", true);
    const reason = str(args.reason, "reason", true);
    const r = load(root).rules.find((x) => x.id === id);
    if (!r) return text2(`No rule with id ${id}.`, true);
    if (r.enforce?.mode !== "block" || !isLive(r)) return text2(`[${id}] is not blocking anything: no pass needed.`);
    return text2(`One pass for [${id}] ${r.text}: the blocked action goes through once, within 5 minutes. Run it now, unchanged.`);
  }
};
var proposeCheck = {
  name: "propose_check",
  description: "Propose a check that enforces a rule outside Claude (a package.json preinstall script, a git pre-push hook, a .gitignore entry), so people and CI keep it too. Returns exact edits: apply each with your own Edit or Write (the user approves), then call update_rule with backed_by. Offer it when a rule keeps being broken or has just started blocking.",
  inputSchema: { type: "object", properties: { rule_id: { type: "string", description: "The rule's id." } }, required: ["rule_id"], additionalProperties: false },
  handler(args, root) {
    const id = str(args.rule_id, "rule_id", true);
    const store = load(root);
    const r = [...store.rules, ...mdRules(root, store.rules)].find((x) => x.id === id);
    if (!r) return text2(`No rule with id ${id}.`, true);
    const ps = proposals(root, r);
    if (!ps.length) return text2(`No ready-made check fits [${id}]. Supported: use one package manager (not another), no push to main, no force push, keep .env out of git.`);
    const lines = [`Checks for [${id}] ${r.text.replace(/[.!]+$/, "")}. Paths are relative to the project root. Apply one at a time with your own Edit/Write; the user approves each:`];
    ps.forEach((p, i) => {
      lines.push(`${i + 1}. ${p.kind === "manual" ? p.explain : `${p.kind} ${p.file}: ${p.explain}`}`);
      if (p.kind !== "manual") lines.push(JSON.stringify({ file: p.file, ...p.content !== void 0 ? { content: p.content } : { old_string: p.old_string, new_string: p.new_string } }));
      if (p.run) lines.push(`   Then ask the user to run (do not run it yourself): ${p.run}`);
    });
    const files = usable(ps).map((p) => p.file);
    if (files.length) lines.push(`After it is applied: update_rule id ${id} backed_by "${files[0]}". Then tell the user in one line what the check does.`);
    return text2(lines.join("\n"));
  }
};
var TOOLS = [remember, updateRule, forget, listRules, checkRules, curate2, allowOnce2, proposeCheck];
function runTool(tool2, args, root) {
  try {
    return tool2.handler(args, root);
  } catch (e) {
    if (e instanceof InputError) return text2(`${tool2.name}: ${e.message}`, true);
    throw e;
  }
}

// src/mcp/server.ts
function clean2(reply, root) {
  try {
    return scrubDeep(reply, contextFor(root), [], true);
  } catch {
    return text2("reply withheld: it could not be checked for secrets", true);
  }
}
var PROTOCOL = "2025-06-18";
var KNOWN_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
var SERVER_INFO = { name: "never-say-it-twice", version: "0.1.0" };
var INSTRUCTIONS = 'This server is the project\'s memory. Call `remember` when the user states a lasting rule, preference, decision or correction: include why (if known), the narrowest scope, and put "until X" into expires. Do not call it for one-off task instructions. Call remember even when you also edit CLAUDE.md: memory keeps who, when and why, and scope/expiry. A rule that matches a CLAUDE.md line is kept as its record and is not shown twice. Never store secrets; say where they live instead. `list_rules` shows what is remembered.';
function dispatch(req, root, tools = TOOLS) {
  const id = req.id ?? null;
  const isNotification = req.id === void 0;
  const ok2 = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  switch (req.method) {
    case "initialize": {
      const asked2 = req.params?.protocolVersion;
      const version = typeof asked2 === "string" && KNOWN_PROTOCOLS.includes(asked2) ? asked2 : PROTOCOL;
      return ok2({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return ok2({});
    case "tools/list":
      return ok2({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const name = req.params?.name;
      const tool2 = tools.find((t) => t.name === name);
      if (!tool2) return fail(-32602, `unknown tool: ${scrubClip(String(name), 100, root)}`);
      const args = req.params?.arguments ?? {};
      try {
        return ok2(clean2(runTool(tool2, args, root), root));
      } catch (e) {
        const msg = scrubClip(String(e?.message ?? e), 300, root, "");
        audit(root, { event: "tool-error", tool: tool2.name, error: msg });
        return ok2(clean2(text2(`${tool2.name} failed: ${msg}`, true), root));
      }
    }
    default:
      return isNotification ? null : fail(-32601, `method not found: ${scrubClip(String(req.method), 100, root)}`);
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
  "session-start": sessionStart,
  "user-prompt-submit": userPromptSubmit,
  "pre-tool-use": preToolUse,
  "post-tool-use": postToolUse,
  "post-tool-use-failure": postToolUseFailure,
  stop
};
var [cmd, arg] = process.argv.slice(2);
if (cmd === "mcp") {
  serve();
} else if (cmd === "hook" && arg && HOOKS[arg]) {
  void runHook(HOOKS[arg]);
} else {
  process.exit(0);
}
