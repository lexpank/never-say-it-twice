// Secret scrubber. Every string that reaches a file this plugin keeps goes through scrub() first.
// A secret is replaced with MARK; the original value is never logged, hashed or returned.
// scrub() is idempotent: scrub(scrub(x)) === scrub(x), because the store re-scrubs on every write.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { once } from "../util/memo.ts";

export const MARK = "[secret removed]";

export type Redaction = { kind: string };
export type ScrubResult = { text: string; redactions: Redaction[] };
export type ScrubContext = {
  /** Literal values known to be secret: from the project's .env files and secret-named environment variables. */
  envValues: string[];
  /** value -> variable name, so a refusal can name the variable. */
  envNames?: Record<string, string>;
  /** Turn the high-entropy detector off (tests use this to check the other detectors alone). */
  noEntropy?: boolean;
};

type Detector = { kind: string; re: RegExp; keep?: number };

// 1. Known token shapes, plus credentials inside commands and URLs. A superset of the hackathon ./check regex.
// `keep` = number of leading capture groups to keep (e.g. the "-u user:" part); the rest becomes MARK.
const SHAPES: Detector[] = [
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
    keep: 1,
  },
  {
    kind: "bearer token",
    re: /\b([Bb]earer\s+)(?!\[secret)(?:[A-Za-z0-9._~+/-]{20,}|(?=[A-Za-z._~+/-]*\d)[A-Za-z0-9._~+/-]{12,})=*/g,
    keep: 1,
  },
  // curl -u user:pass / --user user:pass / sshpass -p pass / mysql -ppass / --password=pass
  { kind: "command credentials", re: /(\s(?:-u|--user)\s+["']?[^\s:"']+:)(?!\[secret)[^\s"']+/g, keep: 1 },
  { kind: "command credentials", re: /(\bsshpass\s+-p\s*)(?!\[secret)\S+/g, keep: 1 },
  { kind: "command credentials", re: /(\b(?:mysql|mysqldump|mariadb)\b[^\n]*?\s-p)(?!\[secret)[^\s-]\S*/g, keep: 1 },
  { kind: "command credentials", re: /(--(?:password|passwd|token|api-key|secret)[= ]\s*["']?)(?!\[secret)[^\s"']{4,}/gi, keep: 1 },
];

// 2. Assignments whose name sounds secret: keep the name, drop the value.
// The keyword may sit anywhere in the name: SECRET_KEY, DB_PASS, DB_PASSWORD_PROD, secret_key_base.
const SECRET_WORD =
  "(?:password|passwd|passphrase|passcode|pass(?![a-z])|pwd(?![a-z])|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth[_-]?key|credentials?|signing[_-]?key)";
const ASSIGNMENT = new RegExp(
  `(\\b[A-Za-z0-9_.-]*?${SECRET_WORD}[A-Za-z0-9_.-]*["']?\\s*(?::|=|=>|:=)\\s*)(?:"([^"\\n]*)"|'([^'\\n]*)'|([^\\s"',;}{)\\]\\[<(]+))`,
  "gi",
);
// "the db password is hunter2!" / "token was abc123def"
const PROSE = new RegExp(`(\\b${SECRET_WORD}\\s+(?:is|was)\\s+)(["']?)(?!\\[secret)([^\\s"',;\\[]{6,})\\2`, "gi");

// Values that are clearly not secrets even next to a secret-sounding name.
const HARMLESS_VALUE =
  /^(?:true|false|null|nil|none|undefined|required|optional|string|number|boolean|empty|redacted|changeme|example|placeholder|<[^>]*>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|process\.env\.[A-Za-z_][A-Za-z0-9_]*|os\.environ.*|env\(.*|\*+|x+|\.\.\.)$/i;

/** Does this value, found next to a secret-sounding name, look like an actual secret? */
function secretValue(value: string, quoted: boolean, after: string): boolean {
  if (value.length < 4 || value.includes(MARK) || HARMLESS_VALUE.test(value)) return false;
  if (after.startsWith("(")) return false; // token = getToken()
  if (/^[A-Za-z_]+(?:\.[A-Za-z_]+)+$/.test(value)) return false; // config.token, settings.db.password
  if (/[^A-Za-z]/.test(value)) return true; // has a digit or symbol
  // Letters only: a short word is prose ("token: refresh", "credentials: 'include'"); a long run is a password.
  return quoted ? value.length >= 8 : value.length >= 16;
}

// 4. High-entropy runs, judged segment by segment so paths and identifiers survive.
const LONG_RUN = /[A-Za-z0-9+/_=.-]{32,}/g;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** camelCase / snake_case / kebab-case identifiers and file names: made of real-looking words. */
export function wordy(seg: string): boolean {
  const ps = seg
    .split(/[_\-.]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])/)
    .filter(Boolean);
  if (ps.length === 0) return true;
  let good = 0;
  let total = 0;
  for (const p of ps) {
    total += p.length;
    if ((/^[A-Za-z]{3,}$/.test(p) && /[aeiouy]/i.test(p)) || /^\d+$/.test(p)) good += p.length;
  }
  return total / ps.length >= 3.5 && good / total >= 0.8;
}

const HASH_CONTEXT = /(?:commit|sha|revision|rev|hash|checksum|digest|md5|integrity|etag|object\s*id|merge)\W{0,3}(?:\w+\W{1,3}){0,2}$/i;
const KEY_CONTEXT = /(?:key|token|secret|passw|pwd|auth|credential|signature|bearer|api)\w*\W{0,3}(?:\w+\W{1,3}){0,2}$/i;

function secretRun(run: string, before: string): boolean {
  if (/sha(?:1|256|384|512)-$/i.test(before) || /^sha(?:1|256|384|512)-/i.test(run)) return false; // integrity hashes
  const hex = run.replace(/^0x/, "");
  if (/^[0-9a-f]+$/i.test(hex)) {
    if (KEY_CONTEXT.test(before)) return true;
    if (HASH_CONTEXT.test(before)) return false;
    if (hex.length === 40) return false; // a bare git SHA-1
    return /[0-9]/.test(hex) && /[a-f]/i.test(hex); // other long hex with no context: treat as a key
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(run)) return KEY_CONTEXT.test(before); // UUID
  const segments = run.split(/[/.]+/).filter(Boolean);
  if (segments.length > 1) {
    // A path or dotted name survives when every substantial segment is a word-like identifier.
    if (segments.every((s) => s.length < 8 || wordy(s))) return false;
    return segments.some((s) => s.length >= 16 && !wordy(s) && entropy(s) > 3.5);
  }
  if (wordy(run)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(run)).length;
  if (classes < 2) return false;
  return entropy(run) > 4.0 || (KEY_CONTEXT.test(before) && entropy(run) > 3.5);
}

// 3. Literal values: every value in the project's .env files (any depth, see walkEnv) and secret-named environment variables.
const HARMLESS_ENV =
  /^(?:true|false|yes|no|on|off|null|none|development|production|staging|test|debug|info|warn|error|localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;
const SECRET_ENV_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|PIN|OTP|SALT|COOKIE|SIGNATURE|CREDENTIALS?|AUTH|PRIVATE)(?:_|\d|$)/i;
const NOT_SECRET_ENV_NAME = /^(?:PWD|OLDPWD|SSH_AUTH_SOCK|XAUTHORITY|GPG_AGENT_INFO|KEYTIMEOUT|.*ASKPASS.*|.*_PATH|.*_DIR|.*_FILE)$/i;

// 4+ chars, digits included; only config words are exempt. MARK's own words are too, or re-scrubbing would nest marks.
function usefulValue(v: string): boolean {
  return v.length >= 4 && !HARMLESS_ENV.test(v) && !MARK.includes(v) && !v.includes(MARK);
}

const ENV_FILE = /^(?:\.env(?:\..+)?|\.envrc)$/;
const SAMPLE_ENV = /\.(?:example|sample|template|dist)$/;
const SKIP_DIRS = new Set([".git", "node_modules", "vendor", "dist", "build", ".venv", "target", "venv", "env", ".next", "coverage", "__pycache__", ".cache"]);
const MAX_DEPTH = 6;
const MAX_DIRS = 3000;

/** Bounded breadth-first walk for .env, .env.* and .envrc files. Follows no symlinks (Dirent says "symlink", not "directory"). */
export function walkEnv(projectRoot: string): string[] {
  const out: string[] = [];
  let queue: string[] = [projectRoot];
  let dirs = 0;
  for (let depth = 0; depth <= MAX_DEPTH && queue.length; depth++) {
    const next: string[] = [];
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

// The walk is kept for the life of the process (a hook asks several times; the MCP server lives all session, so it also refreshes after 30 s).
// shortcut: a .env added in a new deep folder is seen at the next refresh or process; the root and folders that hold an env file are re-checked by mtime on every call.
const walks = new Map<string, { at: number; stamp: string; files: string[] }>();
const mtimes = (paths: string[]) => paths.map((p) => { try { return statSync(p).mtimeMs; } catch { return 0; } }).join(",");
function envFiles(projectRoot: string): string[] {
  const hit = walks.get(projectRoot);
  const dirs = (files: string[]) => [projectRoot, ...new Set(files.map(dirname))];
  if (hit && Date.now() - hit.at < 30_000 && hit.stamp === mtimes(dirs(hit.files))) return hit.files;
  const files = walkEnv(projectRoot);
  walks.set(projectRoot, { at: Date.now(), stamp: mtimes(dirs(files)), files });
  return files;
}

/** A dotenv reader: export, KEY=value and KEY: value, '"` quotes, multi-line quoted values, \n escapes in "", inline # after unquoted whitespace. */
export function parseDotenv(body: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  const lines = body.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*/.exec(lines[n] ?? "");
    if (!m) continue;
    const rest = (lines[n] ?? "").slice(m[0].length);
    const q = rest[0];
    if (q === '"' || q === "'" || q === "`") {
      const start = n;
      let buf = rest.slice(1);
      let end = closeAt(buf, q);
      while (end < 0 && n + 1 < lines.length) {
        buf += "\n" + lines[++n];
        end = closeAt(buf, q);
      }
      if (end < 0) {
        n = start; // unterminated: this line alone, as if unquoted, so the rest of the file is not swallowed
        out.push({ name: m[1]!, value: rest.trim() }, { name: m[1]!, value: rest.slice(1).trim() });
        continue;
      }
      const raw = buf.slice(0, end);
      out.push({ name: m[1]!, value: raw }, { name: m[1]!, value: raw.trim() });
      if (q === '"') out.push({ name: m[1]!, value: raw.replace(/\\(["\\n])/g, (_, c: string) => (c === "n" ? "\n" : c)) });
    } else {
      out.push({ name: m[1]!, value: rest.replace(/\s+#.*$/, "").trim() });
    }
  }
  return out;
}
function closeAt(s: string, q: string): number {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && q === '"') i++;
    else if (s[i] === q) return i;
  }
  return -1;
}

/** A value and what is inside it: its lines, URL user and password (also percent-decoded/encoded), JSON string leaves, and parts of 6+ chars. */
function pieces(v: string): [string, boolean][] {
  const out = new Set<string>([v, v.trim(), encodeURIComponent(v)]);
  const strong = new Set<string>();
  for (const line of v.split("\n")) out.add(line.trim());
  try {
    const u = new URL(v);
    for (const x of [u.username, u.password]) if (x) for (const y of [x, decodeURIComponent(x)]) strong.add(y);
  } catch {
    /* not a URL */
  }
  if (/^\s*[{[]/.test(v))
    try {
      const walk = (x: unknown): void => (typeof x === "string" ? void out.add(x) : x && typeof x === "object" ? Object.values(x).forEach(walk) : void 0);
      walk(JSON.parse(v));
    } catch {
      /* not JSON */
    }
  for (const part of v.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[:@/?#&=,;"'{}\s]+/)) if (part.length >= 6) out.add(part);
  return [...out, ...strong].map((x) => [x, strong.has(x)]);
}

/** A value of a non-secret-named variable that still looks like a secret: 8+ chars, not a plain word, number, path, hostname or IP. */
const plainSecret = (v: string) => v.length >= 8 && !/^[A-Za-z]+$/.test(v) && !/^\d+$/.test(v) && !/^(?:[A-Za-z]:)?[\\/.~]|^[\w.-]+(?:\/[\w.-]+)+\/?$/.test(v) && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(v);

/** value -> name of the variable that holds it. */
function readEnv(projectRoot: string | undefined, env: NodeJS.ProcessEnv): Map<string, string> {
  const found = new Map<string, string>();
  // D1: a secret-named variable counts from 4 chars; another variable only when 8+ and not a word, number, path or host. A URL's user and password always count (4+).
  const add = (name: string, v: string) => {
    const secretNamed = SECRET_ENV_NAME.test(name) && !NOT_SECRET_ENV_NAME.test(name);
    for (const [x, strong] of pieces(v)) if (usefulValue(x) && (strong || secretNamed || plainSecret(x)) && !found.has(x)) found.set(x, name);
  };
  for (const [name, v] of Object.entries(env)) {
    // a DATABASE_URL-style variable holds a password even though its name does not say so
    if (v && ((SECRET_ENV_NAME.test(name) && !NOT_SECRET_ENV_NAME.test(name)) || (/(?:URL|URI|DSN)$/i.test(name) && /:\/\/[^/\s@]*:[^/\s@]+@/.test(v)))) add(name, v);
  }
  if (projectRoot) {
    for (const file of envFiles(projectRoot)) {
      try {
        for (const { name, value } of parseDotenv(readFileSync(file, "utf8"))) add(name, value);
      } catch {
        /* unreadable */
      }
    }
  }
  return found;
}

export function readEnvValues(projectRoot: string | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  // Longest first, so a value that contains another is removed whole.
  return [...readEnv(projectRoot, env).keys()].sort((a, b) => b.length - a.length);
}

// Cached per project, refreshed when any known .env file changes.
const cache = new Map<string, { stamp: string; ctx: ScrubContext }>();
export const contextFor = (projectRoot: string | undefined): ScrubContext => once(`scrub:${projectRoot}`, () => buildContext(projectRoot));
function buildContext(projectRoot: string | undefined): ScrubContext {
  const files = projectRoot ? envFiles(projectRoot) : [];
  const stamp = files
    .map((f) => {
      try {
        return `${f}:${statSync(f).mtimeMs}`;
      } catch {
        return f;
      }
    })
    .join("|");
  const key = projectRoot ?? "";
  const hit = cache.get(key);
  if (hit && hit.stamp === stamp) return hit.ctx;
  const found = readEnv(projectRoot, process.env);
  const ctx: ScrubContext = { envValues: [...found.keys()].sort((a, b) => b.length - a.length), envNames: Object.fromEntries(found) };
  cache.set(key, { stamp, ctx });
  return ctx;
}

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Short values match on token boundaries (so a value of 3000 leaves 30001 alone); long ones as plain substrings. */
function knownRe(v: string): RegExp {
  // a boundary also after an escape that glues a letter to the value: \n \t \r \0 and %XX
  return v.length < 8 ? new RegExp(`(?:(?<![A-Za-z0-9])|(?<=\\\\[nrt0])|(?<=%[0-9A-Fa-f]{2}))${escapeRe(v)}(?![A-Za-z0-9])`, "g") : new RegExp(escapeRe(v), "g");
}

/** The name of the variable whose value occurs in the text, if any. The name is safe to say; the value never is. */
export function containsKnown(text: string, ctx: ScrubContext): string | undefined {
  for (const v of ctx.envValues) if (knownRe(v).test(text)) return ctx.envNames?.[v] ?? "an environment variable";
  return undefined;
}

export function scrub(input: string, ctx: ScrubContext = { envValues: [] }): ScrubResult {
  const redactions: Redaction[] = [];
  let text = input;
  const hit = (kind: string) => redactions.push({ kind });

  for (const v of ctx.envValues) {
    const re = knownRe(v);
    if (re.test(text)) {
      text = text.replace(re, MARK);
      hit("known secret value");
    }
  }

  for (const d of SHAPES) {
    text = text.replace(d.re, (...args: unknown[]) => {
      hit(d.kind);
      const kept = args.slice(1, 1 + (d.keep ?? 0)).map((g) => (typeof g === "string" ? g : ""));
      return kept.join("") + MARK;
    });
  }

  text = text.replace(
    ASSIGNMENT,
    (whole: string, prefix: string, dq: string | undefined, sq: string | undefined, bare: string | undefined, offset: number, all: string) => {
      const value = dq ?? sq ?? bare ?? "";
      if (!secretValue(value, dq !== undefined || sq !== undefined, all.slice(offset + whole.length))) return whole;
      hit("secret assignment");
      const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : "";
      return `${prefix}${quote}${MARK}${quote}`;
    },
  );

  text = text.replace(PROSE, (whole: string, prefix: string, quote: string, value: string, offset: number, all: string) => {
    if (!/[^A-Za-z]/.test(value) || !secretValue(value, quote !== "", all.slice(offset + whole.length))) return whole;
    hit("secret in prose");
    return `${prefix}${quote}${MARK}${quote}`;
  });

  if (!ctx.noEntropy) {
    text = text.replace(LONG_RUN, (run: string, offset: number, all: string) => {
      if (!secretRun(run, all.slice(Math.max(0, offset - 40), offset))) return run;
      hit("high-entropy string");
      return MARK;
    });
  }

  return { text, redactions };
}

const ISO = (v: string) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v));
const RULE_ID = (v: string) => /^r_[a-z2-9]{8}$/.test(v);
const ENUM = (v: string) => /^(?:user|claude|failure|decision|constraint|lesson|preference|active|expired|stale|superseded|retired|date|until-merged|until-file-gone|manual|remind|block)$/.test(v);
/** Fields that hold structure, not prose. A string there is left alone only when it has the field's exact shape: a mangled id or date would corrupt the record. */
const STRUCTURAL: Record<string, (v: string) => boolean> = {
  id: RULE_ID, supersededBy: RULE_ID, supersedes: RULE_ID, when: ISO, at: ISO, lastSurfaced: ISO, firstAt: ISO, lastAt: ISO, status: ENUM, kind: ENUM, who: ENUM, type: ENUM, mode: ENUM,
};

/** Scrub every string inside a JSON-like value, returning a new value. strict: no field is exempt (hand-edited records). */
export function scrubDeep<T>(value: T, ctx: ScrubContext, out: Redaction[] = [], strict = false, key?: string): T {
  if (typeof value === "string") {
    if (!strict && key && STRUCTURAL[key]?.(value)) return value;
    const r = scrub(value, ctx);
    out.push(...r.redactions);
    return r.text as T;
  }
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, ctx, out, strict, key)) as T;
  if (value && typeof value === "object") {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const kr = scrub(k, ctx);
      if (kr.text !== k) out.push(...kr.redactions); // a key that would change is dropped with its value
      else res[k] = scrubDeep(v, ctx, out, strict, k);
    }
    return res as T;
  }
  return value;
}

/** Scrub first, then clip to n chars (a clipped secret no longer matches its shape or literal). Appends "..." when it cuts. */
export function scrubClip(text: string, n: number, root?: string, tail = "..."): string {
  const t = scrub(text, contextFor(root)).text;
  return t.length > n ? t.slice(0, n - tail.length) + tail : t;
}

/**
 * True when what is left after scrubbing is not worth keeping: fewer than three real words
 * outside the removed parts. "Use the staging key: [secret removed]" is kept; a bare key is not.
 */
export function mostlySecret(scrubbed: string): boolean {
  const words = scrubbed.split(MARK).join(" ").match(/[A-Za-z]{2,}/g) ?? [];
  return words.length < 3;
}
