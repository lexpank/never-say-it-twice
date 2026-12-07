// One PreToolUse's inputs, loaded once and bounded (S20): rules (stored + CLAUDE.md lines) and the size limits that keep a hook fast.
import type { Rule } from "../store/schema.ts";
import { load, type Loaded } from "../store/store.ts";
import { mdRules } from "../enforce/mdrules.ts";

/** A longer command is matched on its first 8 KB only, and never gets a pass. */
export const MAX_COMMAND = 8 * 1024;
const MAX_RULE_TEXT = 2 * 1024;
const MAX_PATTERNS = 32;
/** Rules evaluated per call, newest first. */
export const MAX_RULES = 500;

const tooBig = (r: Rule) => r.text.length > MAX_RULE_TEXT || (r.scope.commands?.length ?? 0) > MAX_PATTERNS || (r.enforce?.match?.commands?.length ?? 0) > MAX_PATTERNS;
const clip = (r: Rule): Rule => ({
  ...r,
  text: r.text.slice(0, MAX_RULE_TEXT),
  scope: r.scope.commands ? { ...r.scope, commands: r.scope.commands.slice(0, MAX_PATTERNS) } : r.scope,
  ...(r.enforce?.match?.commands ? { enforce: { ...r.enforce, match: { ...r.enforce.match, commands: r.enforce.match.commands.slice(0, MAX_PATTERNS) } } } : {}),
});

/** At most MAX_RULES rules (newest first), each with bounded text and pattern list. */
export const bounded = (rules: Rule[]): Rule[] => {
  const kept = rules.length > MAX_RULES ? [...rules].sort((a, b) => (a.when < b.when ? 1 : a.when > b.when ? -1 : 0)).slice(0, MAX_RULES) : rules;
  return kept.some(tooBig) ? kept.map((r) => (tooBig(r) ? clip(r) : r)) : kept;
};

/** The store and every rule that can apply, read once for the whole call. */
export function loadRules(root: string): { store: Loaded; all: Rule[] } {
  const store = load(root);
  return { store, all: store.readOnly ? [] : bounded([...store.rules, ...mdRules(root, store.rules)]) };
}
