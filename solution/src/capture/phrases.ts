// Does a user message state a lasting rule? Deterministic and fast; Claude makes the final call.
//   strong: "from now on…", "never…", "don't touch X until Y", "we decided…" -> nudge Claude right away
//   weak:   corrections ("no, actually…", "…instead", "because…") -> check at the end of the turn

export type Tier = "strong" | "weak" | null;

const STRONG: RegExp[] = [
  /\bfrom now on\b/i,
  /\bgoing forward\b/i,
  /\bin (?:this|our) (?:project|repo|repository|codebase|team)\b/i,
  /\b(?:always|never)\s+\w+/i,
  /\b(?:don'?t|do not|never)\b[^.?!]{0,80}\buntil\b/i,
  /\buntil\b[^.?!]{0,60}\b(?:merged|released|deployed|shipped|launched|finished|fixed|done)\b/i,
  /\bremember (?:that|to|this)\b/i,
  /\bmake sure (?:to|you|that|we)\b/i,
  /\bwe (?:decided|agreed|chose|settled on)\b/i,
  /\bthe rule is\b/i,
  /\bstop (?:doing|using|adding|running|creating)\b/i,
  /\b(?:we|i) (?:prefer|want you to|like to)\b/i,
  /\b(?:don'?t|do not)\s+(?:ever\s+)?(?:use|touch|edit|change|modify|run|commit|push|delete|remove|add|install|import|call|rename)\b/i,
  /\b(?:use|run|prefer)\b[^.?!]{1,40}\binstead of\b/i,
  /\b(?:is|are) (?:off[- ]limits|frozen|deprecated)\b/i,
];

const WEAK: RegExp[] = [
  /^\s*(?:no|nope|wrong|actually|not quite|that'?s not|that is not|incorrect)\b/i,
  /\binstead\b/i,
  /\bthat'?s why\b/i,
  /\bthe reason (?:is|was)\b/i,
  /\b(?:because|since)\b[^.?!]{3,}/i,
  /\bit (?:should|must) be\b/i,
];

const QUESTION = /^\s*(?:how|what|why|when|where|which|who|can|could|should|would|is|are|do|does|did|will)\b[^\n]*\?\s*$/i;

export function detect(prompt: string): Tier {
  const text = prompt.slice(0, 4_000);
  let tier: Tier = STRONG.some((r) => r.test(text)) ? "strong" : WEAK.some((r) => r.test(text)) ? "weak" : null;
  // "should we always use pnpm?" asks; it doesn't decide.
  if (tier && QUESTION.test(text.trim())) tier = tier === "strong" ? "weak" : null;
  return tier;
}

/** A short excerpt to quote back to Claude at the end of the turn. */
export function snippet(prompt: string, max = 200): string {
  const one = prompt.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}
