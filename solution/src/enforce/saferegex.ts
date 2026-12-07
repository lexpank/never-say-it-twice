// The safe subset of regular expressions a command pattern may use (S20 D): a pattern from a rule runs on every Bash
// command, and JS cannot interrupt a regex, so catastrophic backtracking would stall the hook. Checked on write and on load.

export const MAX_PATTERN = 200;
const MAX_LOOKBEHIND = 20;
const MAX_QUANTIFIED_GROUPS = 6;
const MAX_DOT_STARS = 3;

/** Forms the plugin itself writes: each repeats a group whose parts cannot match the same text two ways (\s and \S are disjoint), so they are exempt and cost no length. */
export const WORDS_TAIL = String.raw`(?:\s+\S+)*`;
export const WRAPPER_PREFIX = "(?:^|&&|\\|\\||[;|\\n])\\s*(?:(?:sudo|time|env|[A-Za-z_]\\w*=(?:'[^']*'|\"[^\"]*\"|\\S*))\\s+)*(?:\\S*\\/)?";

/** Why a pattern is outside the subset, or undefined when it is fine (and a valid regex). */
export function patternProblem(pattern: string): string | undefined {
  let p = pattern.split(WORDS_TAIL).join("").split(WRAPPER_PREFIX).join("");
  if (p.length > MAX_PATTERN) return `longer than ${MAX_PATTERN} characters`;
  try {
    new RegExp(pattern);
  } catch (e) {
    return `not a valid regular expression: ${(e as Error).message}`;
  }
  type G = { q: boolean; alt: boolean; start: number; behind: boolean };
  const stack: G[] = [{ q: false, alt: false, start: 0, behind: false }];
  let quantified = 0, dots = 0, last = "";
  const quant = (at: number): number => {
    const c = p[at];
    if (c === "*" || c === "+") return 1;
    if (c === "?") return -1; // optional: counts as quantified, never repeats
    const m = c === "{" ? /^\{(\d+)(,(\d*))?\}/.exec(p.slice(at)) : null;
    return m ? (m[2] || Number(m[1]) > 1 ? 1 : -1) : 0;
  };
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === "\\") {
      if (/[1-9k]/.test(p[i + 1] ?? "")) return "uses a backreference";
      last = p.slice(i, i + 2);
      i++;
    } else if (c === "[") {
      for (i++; i < p.length && p[i] !== "]"; i++) if (p[i] === "\\") i++;
      last = "[]";
    } else if (c === "(") {
      stack.push({ q: false, alt: false, start: i, behind: p.startsWith("(?<=", i) || p.startsWith("(?<!", i) });
      last = "";
    } else if (c === "|") stack.at(-1)!.alt = true;
    else if (c === ")") {
      const g = stack.pop();
      if (!g || !stack.length) return "unbalanced parentheses";
      if (g.behind && i - g.start - 4 > MAX_LOOKBEHIND) return `a lookbehind longer than ${MAX_LOOKBEHIND} characters`;
      const k = quant(i + 1);
      if (k) quantified++;
      if (k > 0 && (g.q || g.alt)) return "a repeated group that holds a quantifier or alternatives (nested quantifiers)";
      stack.at(-1)!.q ||= g.q;
      stack.at(-1)!.alt ||= g.alt;
      last = ")";
    } else if (c === "*" || c === "+" || (c === "{" && quant(i) !== 0)) {
      if (last === "." && ++dots > MAX_DOT_STARS) return `more than ${MAX_DOT_STARS} open-ended .* or .+`;
      if (last !== ")") stack.at(-1)!.q = true; // a quantifier on a group is judged when the group closes
      if (c === "{") i = p.indexOf("}", i);
      last = "";
    } else last = c;
  }
  return quantified > MAX_QUANTIFIED_GROUPS ? `more than ${MAX_QUANTIFIED_GROUPS} quantified groups` : undefined;
}

const cache = new Map<string, RegExp | undefined>();
/** The pattern as a RegExp, or undefined when it is outside the subset: the matcher is then disabled, never run. */
export function safeRegex(pattern: string): RegExp | undefined {
  if (!cache.has(pattern)) cache.set(pattern, patternProblem(pattern) ? undefined : new RegExp(pattern));
  return cache.get(pattern);
}

/** The longest text a pattern runs on at once: a hook must stay fast whatever the command or prompt (S20.1). */
export const MAX_SUBJECT = 2048;
/** Does the pattern match? A long subject is cut at ; & | and newlines, and each piece is clipped, so the work stays linear in its length. */
export function testCapped(re: RegExp, subject: string): boolean {
  if (subject.length <= MAX_SUBJECT) return re.test(subject);
  return subject.split(/[;&|\n]+/).some((part) => re.test(part.slice(0, MAX_SUBJECT)));
}
