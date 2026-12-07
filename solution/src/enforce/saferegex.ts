// What a command pattern may be (S20, H2): a pattern from a rule runs on every Bash command, and JS cannot interrupt a regex, so
// catastrophic backtracking would stall the hook. Patterns are compiled with V8's `l` flag (linear-time engine): one that cannot run
// in linear time (lookahead, backreference) fails to compile and is refused. Where the engine is missing, a stricter syntactic check applies.
import { setFlagsFromString } from "node:v8";

setFlagsFromString("--enable-experimental-regexp-engine"); // the same as launching node with the flag; harmless where it is unknown
/** Is the linear engine here? Decided once per process. */
export const LINEAR = (() => {
  try {
    new RegExp("a", "l");
    return true;
  } catch {
    return false;
  }
})();

export const MAX_PATTERN = 200;
const MAX_OPEN_ENDED = 2; // fallback only

/** Forms the plugin itself writes: each repeats a group whose parts cannot match the same text two ways (\s and \S are disjoint), so they are exempt and cost no length. */
export const WORDS_TAIL = String.raw`(?:\s+\S+)*`;
export const WRAPPER_PREFIX = "(?:^|&&|\\|\\||[;|\\n])\\s*(?:(?:sudo|time|env|[A-Za-z_]\\w*=(?:'[^']*'|\"[^\"]*\"|\\S*))\\s+)*(?:\\S*\\/)?";

/** Why a pattern is refused, or undefined when it is fine (and a valid regex). */
export function patternProblem(pattern: string): string | undefined {
  const p = pattern.split(WORDS_TAIL).join("").split(WRAPPER_PREFIX).join("");
  if (p.length > MAX_PATTERN) return `longer than ${MAX_PATTERN} characters`;
  try {
    new RegExp(pattern, LINEAR ? "l" : "");
  } catch (e) {
    return /linear time/.test((e as Error).message) ? "uses a lookahead or a backreference, which cannot be matched in linear time (a lookbehind or plain (?:\\s|$) forms are fine)" : `not a valid regular expression: ${(e as Error).message}`;
  }
  return LINEAR ? undefined : heuristicProblem(p);
}

/** Without the linear engine: no backreference, no repeated group holding a quantifier or alternatives, at most 2 open-ended quantifiers per alternative. */
export function heuristicProblem(p: string): string | undefined {
  type G = { q: boolean; alt: boolean; start: number };
  const stack: G[] = [{ q: false, alt: false, start: 0 }];
  let open = 0, worst = 0, last = "";
  // 1: open-ended (* + {n,}); -1: bounded or optional (? {n} {n,m}); 0: none
  const quant = (at: number): number => {
    const c = p[at];
    if (c === "*" || c === "+") return 1;
    if (c === "?") return -1;
    const m = c === "{" ? /^\{(\d+)(,(\d*))?\}/.exec(p.slice(at)) : null;
    return m ? (m[2] && !m[3] ? 1 : -1) : 0;
  };
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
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
      stack.at(-1)!.alt = true;
      if (stack.length === 1) (worst = Math.max(worst, open)), (open = 0);
      last = "";
    } else if (c === ")") {
      const g = stack.pop();
      if (!g || !stack.length) return "unbalanced parentheses";
      const k = quant(i + 1);
      if (k > 0 && (g.q || g.alt)) return "a repeated group that holds a quantifier, an optional part or alternatives (nested quantifiers)";
      if (k > 0) open++;
      stack.at(-1)!.q ||= g.q || k !== 0;
      stack.at(-1)!.alt ||= g.alt;
      last = ")";
    } else if ((c === "*" || c === "+" || c === "?" || (c === "{" && quant(i) !== 0)) && last !== "(" && last !== "q") {
      if (last !== ")" && c !== "?") open++; // a quantifier on a group is judged when the group closes
      if (last !== ")") stack.at(-1)!.q = true;
      if (c === "{") i = p.indexOf("}", i);
      last = "q"; // a ? right after is the lazy mark
    } else last = c === "?" || c === "*" || c === "+" ? last : c;
  }
  if (stack.length > 1) return "unbalanced parentheses";
  return Math.max(worst, open) > MAX_OPEN_ENDED ? `more than ${MAX_OPEN_ENDED} open-ended quantifiers (* + {n,})` : undefined;
}

const cache = new Map<string, RegExp | undefined>();
/** The pattern as a RegExp, or undefined when it is outside the subset: the matcher is then disabled, never run. */
export function safeRegex(pattern: string): RegExp | undefined {
  if (!cache.has(pattern)) cache.set(pattern, patternProblem(pattern) ? undefined : new RegExp(pattern, LINEAR ? "l" : ""));
  return cache.get(pattern);
}

/** The longest text a pattern runs on at once: a hook must stay fast whatever the command or prompt (S20.1). */
export const MAX_SUBJECT = 2048;
/** Does the pattern match? A long subject is cut at ; & | and newlines, and each piece is clipped, so the work stays linear in its length. */
export function testCapped(re: RegExp, subject: string): boolean {
  if (subject.length <= MAX_SUBJECT) return re.test(subject);
  return subject.split(/[;&|\n]+/).some((part) => re.test(part.slice(0, MAX_SUBJECT)));
}
