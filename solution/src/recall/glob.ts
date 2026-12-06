// Glob matching on project-relative, "/"-separated paths. Node 20 has no stable path.matchesGlob.
// Supports **, *, ?, {a,b}. A pattern with no wildcard means that file or everything under that folder.

const cache = new Map<string, RegExp>();

/** "./src/x/" -> "src/x/", "/src/x" -> "src/x" (patterns and paths are relative to the project root). */
export function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
}

export function globToRegExp(glob: string): RegExp {
  const g = normPath(glob.trim());
  const hit = cache.get(g);
  if (hit) return hit;
  let re: string;
  if (!/[*?{]/.test(g)) {
    const base = g.replace(/\/+$/, "").replace(/[.+^$()|[\]\\]/g, "\\$&");
    re = `^${base}(?:/.*)?$`;
  } else {
    re = "^";
    for (let i = 0; i < g.length; i++) {
      const c = g[i]!;
      if (c === "*") {
        if (g[i + 1] === "*") {
          const slashAfter = g[i + 2] === "/";
          re += slashAfter ? "(?:.*/)?" : ".*";
          i += slashAfter ? 2 : 1;
        } else re += "[^/]*";
      } else if (c === "?") re += "[^/]";
      else if (c === "{") {
        const end = g.indexOf("}", i);
        if (end < 0) re += "\\{";
        else {
          re += `(?:${g.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\*?]/g, "\\$&")).join("|")})`;
          i = end;
        }
      } else if (".+^$()|[]\\".includes(c)) re += `\\${c}`;
      else re += c;
    }
    re += g.endsWith("/") ? ".*$" : "$";
  }
  const out = new RegExp(re);
  cache.set(g, out);
  return out;
}

export function matchesGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(normPath(path));
}

export function matchesAny(path: string, globs: string[] | undefined): boolean {
  return !!globs?.some((g) => matchesGlob(path, g));
}

/** Path-like words in free text or a shell command: "src/pages/checkout", "./a/b.ts", "Summary.tsx". */
export function pathsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|[\s"'`(=])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)+\/?|[\w-]+\.[a-z]{1,5})(?=$|[\s"'`),:;])/gi)) {
    out.add(normPath(m[1]!));
  }
  return [...out];
}
