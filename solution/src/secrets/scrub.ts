// Secret scrubber. Every string that reaches a file this plugin keeps goes through scrub() first.
// A secret is replaced with MARK; the original value is never logged, hashed or returned.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MARK = "[secret removed]";

export type Redaction = { kind: string };
export type ScrubResult = { text: string; redactions: Redaction[] };
export type ScrubContext = { envValues: string[] };

type Detector = { kind: string; re: RegExp };

// 1. Known token shapes. A superset of the hackathon ./check regex.
const SHAPES: Detector[] = [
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
  { kind: "basic auth", re: /\b[Bb]asic\s+[A-Za-z0-9+/]{16,}={0,2}/g },
];

// 2. Assignments whose name sounds secret: keep the name, drop the value.
const SECRET_NAME =
  "(?:[A-Za-z0-9_.-]*?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?key|credentials?))";
const ASSIGNMENT = new RegExp(
  `(${SECRET_NAME}["']?\\s*(?::|=|=>)\\s*)(?:"([^"\\n]{4,})"|'([^'\\n]{4,})'|([^\\s"',;}{)\\]<]{4,}))`,
  "gi",
);
// Values that are clearly not secrets even next to a secret-sounding name.
const HARMLESS_VALUE = /^(?:true|false|null|none|undefined|required|optional|string|number|boolean|<[^>]*>|\$\{?[A-Z_][A-Z0-9_]*\}?|process\.env\.[A-Z_][A-Z0-9_]*|os\.environ.*|env\(.*|\[secret removed\]|\*+|x+|\.\.\.)$/i;

// 4. High-entropy runs.
const LONG_RUN = /[A-Za-z0-9+/_=-]{32,}/g;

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

function looksLikeSecretRun(run: string): boolean {
  if (/^[0-9a-f]{40}$/i.test(run) || /^[0-9a-f]{64}$/i.test(run)) return false; // git SHA-1 / SHA-256
  if (/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(run)) return false; // UUID
  if (/^[A-Za-z]+(?:[-_][A-Za-z]+)+$/.test(run)) return false; // kebab/snake words: some-long-file-name
  if (/^[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*$/.test(run) && !/[0-9]/.test(run)) return false; // no digits at all
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(run)).length;
  if (classes < 2) return false;
  return entropy(run) > 4.0;
}

// 3. Literal values from the project's .env files.
const HARMLESS_ENV = /^(?:true|false|yes|no|on|off|null|none|development|production|staging|test|debug|info|warn|error|localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;

export function readEnvValues(projectRoot: string | undefined): string[] {
  if (!projectRoot) return [];
  let names: string[];
  try {
    names = readdirSync(projectRoot);
  } catch {
    return [];
  }
  const values = new Set<string>();
  for (const name of names) {
    if (!/^\.env(?:\..+)?$/.test(name) || /\.(?:example|sample|template|dist)$/.test(name)) continue;
    let body: string;
    try {
      body = readFileSync(join(projectRoot, name), "utf8");
    } catch {
      continue;
    }
    for (const line of body.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      let v = (m[1] ?? "").trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      else v = v.replace(/\s+#.*$/, "");
      if (v.length < 8 || HARMLESS_ENV.test(v) || /^\d+$/.test(v) || /^\.?\.?\/[\w./-]*$/.test(v)) continue;
      values.add(v);
    }
  }
  // Longest first, so a value that contains another is removed whole.
  return [...values].sort((a, b) => b.length - a.length);
}

const cache = new Map<string, ScrubContext>();
export function contextFor(projectRoot: string | undefined): ScrubContext {
  const key = projectRoot ?? "";
  let ctx = cache.get(key);
  if (!ctx) {
    ctx = { envValues: readEnvValues(projectRoot) };
    cache.set(key, ctx);
  }
  return ctx;
}

export function scrub(input: string, ctx: ScrubContext = { envValues: [] }): ScrubResult {
  const redactions: Redaction[] = [];
  let text = input;

  for (const v of ctx.envValues) {
    if (text.includes(v)) {
      text = text.split(v).join(MARK);
      redactions.push({ kind: "project env value" });
    }
  }

  for (const d of SHAPES) {
    text = text.replace(d.re, (match, scheme: unknown) => {
      redactions.push({ kind: d.kind });
      if (d.kind === "url credentials" && typeof scheme === "string") return `${scheme}${MARK}@`;
      return MARK;
    });
  }

  text = text.replace(ASSIGNMENT, (whole, prefix: string, dq?: string, sq?: string, bare?: string) => {
    const value = dq ?? sq ?? bare ?? "";
    if (HARMLESS_VALUE.test(value) || value.includes(MARK)) return whole;
    redactions.push({ kind: "secret assignment" });
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : "";
    return `${prefix}${quote}${MARK}${quote}`;
  });

  text = text.replace(LONG_RUN, (run) => {
    if (!looksLikeSecretRun(run)) return run;
    redactions.push({ kind: "high-entropy string" });
    return MARK;
  });

  return { text, redactions };
}

/** Scrub every string inside a JSON-like value, returning a new value. */
export function scrubDeep<T>(value: T, ctx: ScrubContext, out: Redaction[] = []): T {
  if (typeof value === "string") {
    const r = scrub(value, ctx);
    out.push(...r.redactions);
    return r.text as T;
  }
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, ctx, out)) as T;
  if (value && typeof value === "object") {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) res[k] = scrubDeep(v, ctx, out);
    return res as T;
  }
  return value;
}

/**
 * True when what is left after scrubbing is not worth keeping: fewer than three real words
 * outside the removed parts. "Use the staging key: [secret removed]" is kept; a bare key is not.
 */
export function mostlySecret(_original: string, scrubbed: string): boolean {
  const left = scrubbed.split(MARK).join(" ");
  const words = left.match(/[A-Za-z]{2,}/g) ?? [];
  return words.length < 3;
}
