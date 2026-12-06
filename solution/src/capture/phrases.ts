// Does a user message state a lasting rule? Deterministic and fast; Claude makes the final call.
//   strong: "from now on…", "never…", "don't touch X until Y", "we decided…" -> nudge Claude right away
//   weak:   corrections ("no, the config is…"), reasons next to a rule-like clause -> check at the end of the turn

export type Tier = "strong" | "weak" | null;

// Sentence start: the beginning of the message, or after a full stop / new line.
const START = String.raw`(?:^|[.!?]\s+|\n\s*)`;

const STRONG: RegExp[] = [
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
  /^\s*(?:put|keep|place|store)\b.{1,40}\b(?:in|under|inside)\s+\S*[/.]\S*/i,
];

// Habits stated as facts. HABIT: a rule when the message is also a short statement (no question, no task request). HABIT_STRICT: only next to a normative word.
const HABIT: RegExp[] = [
  /\bwe (?:use|run|deploy|ship|target|write)\b/i,
  /\bwe(?:'|’)re on\b|\bwe are on\b/i,
  /\b(?:goes|go|live|lives|belongs?) (?:next to|under|in [\w.-]*[/.][\w.-]*|in .{0,30} next to)/i, // "lives in config/", "lives in config/app.yaml", not "goes in the header"
  /\bin (?:this|our) (?:project|repo|repository|codebase|team)\b(?!['’]s)/i,
  /\bmake sure (?:to|you|that|we)\b/i,
];
const HABIT_STRICT: RegExp[] = [/\bis (?:only|never)\b/i, new RegExp(`${START}prefer\\b`, "i")];
const TASK = /^\s*(?:add|fix|create|implement|refactor|write|update|make(?! sure)|build)\b|\b(?:can you|please)\b/i;

const DONT_VERB = /\b(?:don'?t|do not)\s+(ever\s+)?(?:use|touch|edit|change|modify|run|commit|push|delete|remove|add|install|import|call|rename)\b/gi;
const TARGET =
  /[\w.-]+\/[\w.-]*|\w\.[a-z]{1,5}\b|\b(?:files?|folders?|director(?:y|ies)|modules?|packages?|dependenc(?:y|ies)|configs?|tests?|migrations?|branch(?:es)?|main|master|prod|production|generated|lockfile|npm|yarn|pnpm|pip|git|docker|jest|vitest|eslint|prettier|webpack|vite)\b/i;

/** "don't edit generated files" states a rule; "don't run it, just show me the diff" is about this task. */
function strongDont(text: string): boolean {
  for (const m of text.matchAll(DONT_VERB)) {
    if (m[1]) return true; // "don't ever …"
    const after = (text.slice(m.index + m[0].length).match(/^[^.?!\n]*/)?.[0] ?? "");
    if (/^\s*(?:it|this|that|yet|now|just)\b/i.test(after)) continue;
    if (/\b(?:again|anymore|any more)\b/i.test(after)) return true;
    if (TARGET.test(after.split(/\s+/).slice(0, 7).join(" "))) return true;
  }
  return false;
}

// A reason or a rule-like clause: "because" only counts as a signal next to one.
const NORMATIVE = /\b(?:don'?t|do not|never|always|should(?:n'?t)?|must(?:n'?t)?)\b|\buse\b[^.?!]{1,40}\binstead\b/i;
const NO_CONTENT = String.raw`(?!(?:worries|worry|thanks|thank|problem|rush|need|let me|let's|i'll|i will|hold on|wait|never ?mind|sorry|idea)\b)`;

const WEAK: RegExp[] = [
  // A correction opens the message and has something after it.
  new RegExp(String.raw`^\s*(?:no|nope|wrong|actually|not quite|that'?s not|that is not|incorrect)\b[,:\s-]+${NO_CONTENT}\S+(?:\s+\S+){2,}`, "i"),
  /\bthat'?s why\b/i,
  /\bthe reason (?:is|was)\b/i,
  /^\s*because\b[^.?!]{3,}/i, // a reason given on its own, as the answer to "why?"
  /\bit (?:should|must) be\b/i,
];

const QUESTION = /^\s*(?:how|what|why|when|where|which|who|can|could|should|would|is|are|do|does|did|will)\b[^\n]*\?\s*$/i;

function isWeak(text: string): boolean {
  if (WEAK.some((r) => r.test(text))) return true;
  return /\b(?:because|since)\b[^.?!]{3,}/i.test(text) && NORMATIVE.test(text);
}

export function detect(prompt: string): Tier {
  const text = prompt.slice(0, 4_000);
  const short = HABIT.some((r) => r.test(text)) && !/\?/.test(text) && text.length < 120 && !TASK.test(text);
  const habit = HABIT.some((r) => r.test(text)) || HABIT_STRICT.some((r) => r.test(text));
  let tier: Tier = STRONG.some((r) => r.test(text)) || strongDont(text) || short || (habit && NORMATIVE.test(text)) ? "strong" : habit || isWeak(text) ? "weak" : null;
  // "should we always use pnpm?" asks; it doesn't decide.
  if (tier && QUESTION.test(text.trim())) tier = tier === "strong" ? "weak" : null;
  return tier;
}

/** A short excerpt to quote back to Claude at the end of the turn. */
export function snippet(prompt: string, max = 200): string {
  const one = prompt.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}
