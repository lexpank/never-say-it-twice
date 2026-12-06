// Glob matching on project-relative, "/"-separated paths. Node 20 has no stable path.matchesGlob.
// Supports **, *, ?, {a,b}. A pattern with no wildcard means that file or everything under that folder.

const cache = new Map<string, RegExp>();

/** "./src/x/" -> "src/x/", "/src/x" -> "src/x" (patterns and paths are relative to the project root). */
export function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/{2,}/g, "/");
}

export function globToRegExp(glob: string): RegExp {
  const raw = glob.trim();
  const hit = cache.get(raw);
  if (hit) return hit;
  let g = normPath(raw);
  // Like gitignore: a pattern with no slash matches by name at any depth; one with a slash is anchored at the root.
  const anchored = /^\.?\//.test(raw) || g.replace(/\/+$/, "").includes("/");
  const head = anchored ? "^" : "^(?:.*/)?";
  let tail = "";
  let body = "";
  if (g.endsWith("/**")) {
    g = g.slice(0, -3); // "dir/**" is dir itself and everything under it
    tail = "(?:/.*)?";
  } else if (!/[*?{]/.test(g)) {
    g = g.replace(/\/+$/, ""); // a plain name: that file, or that folder and all below
    tail = "(?:/.*)?";
  } else if (g.endsWith("/")) tail = ".*";
  if (!/[*?{]/.test(g)) body = g.replace(/[.+^$()|[\]\\]/g, "\\$&");
  else {
    for (let i = 0; i < g.length; i++) {
      const c = g[i]!;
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
  cache.set(raw, out);
  return out;
}

export function matchesGlob(path: string, glob: string): boolean {
  return globToRegExp(glob).test(normPath(path));
}

export function matchesAny(path: string, globs: string[] | undefined): boolean {
  return !!globs?.some((g) => matchesGlob(path, g));
}

/** The part of a glob before its first wildcard, cut back to a folder: "src/pages/*.tsx" -> "src/pages". */
function fixedDir(g: string): string {
  const i = g.search(/[*?{[]/);
  const fixed = i < 0 ? g : g.slice(0, i);
  return i < 0 ? fixed.replace(/\/+$/, "") : fixed.slice(0, Math.max(0, fixed.lastIndexOf("/"))).replace(/\/+$/, "");
}

/**
 * Does a path-like word from a command or prompt fall under one of the rule globs? A word with wildcards
 * ("src/pages/checkout/*.tsx") is judged by its fixed folder: it matches when that folder is inside the
 * rule's scope, or the rule's scope is inside that folder.
 */
export function tokenMatchesAny(token: string, globs: string[] | undefined): boolean {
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

/** Path-like words in free text or a shell command: "src/pages/checkout", "./a/b.ts", "Summary.tsx", "src/*.tsx". */
export function pathsIn(text: string): string[] {
  const out = new Set<string>();
  // Shell separators and quotes end a word, so "ls src/x|wc" and "cp a src/x/>y" still show their paths.
  for (const word of text.split(/[\s|<>&;()"'`=,]+/)) {
    const w = word.replace(/[:.!?]+$/, "");
    if (!w || /^[a-z]\.[a-z]$/i.test(w)) continue;
    const pathy = /^[\w@.~*?{}[\]+-]*\/[\w@.~*?{}[\]/+-]*$/.test(w) && /[\w*?]/.test(w);
    const file = /^[\w@.*?{}-]*[\w*?}-]\.[a-z]{1,5}$/i.test(w);
    if (pathy || file) out.add(normPath(w));
  }
  return [...out];
}
