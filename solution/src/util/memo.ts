// A memo that lives for one hook run (S20): what the run reads from disk or derives is computed once. Outside a hook (tests, the MCP server) nothing is kept.
let scope: Map<unknown, unknown> | undefined;

/** Start (true) or end (false) the memo of one hook run. */
export const memoOn = (on: boolean) => void (scope = on ? new Map() : undefined);

export function once<T>(key: unknown, make: () => T): T {
  if (!scope) return make();
  if (!scope.has(key)) scope.set(key, make());
  return scope.get(key) as T;
}
