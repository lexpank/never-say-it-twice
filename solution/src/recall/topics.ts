// Keywords for prompt-time recall: deterministic, so tests can pin them.

export const STOP = new Set(
  (
    "a an the and or but if then else when while for to of in on at by with from into onto over under about after before " +
    "this that these those it its is are was were be been being do does did done don't dont doesn't not no yes " +
    "we you i they he she our your my their me us them can could should would will shall may might must " +
    "always never ever from now on going forward until unless only also just still please make sure remember " +
    "use using used run running file files code thing things stuff something anything everything here there " +
    "project repo repository folder dir directory instead because rule rules want need like keep let lets " +
    "every each all any some more most less very really much many new old good bad same other"
  ).split(" "),
);

// Extra words that make poor derived topics: folder names every project has, and everyday verbs.
// Only deriveTopics drops them: a rule's explicit topics and the prompt's words are left alone.
const DERIVE_STOP = new Set(
  (
    "src lib app apps test tests spec packages package components component pages page utils util index main dist build " +
    "fail failed failure error errors public assets edit add fix leave keep alone change update touch modify create delete remove write read next source code"
  ).split(" "),
);

export function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("es") && /(?:ss|sh|ch|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/** Lowercase word stems in text (camelCase and snake_case split), stopwords removed. */
export function words(text: string): Set<string> {
  const out = new Set<string>();
  const spaced = text.replace(/['’]/g, "").replace(/([a-z])([A-Z])/g, "$1 $2");
  for (const w of spaced.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []) {
    if (!STOP.has(w)) out.add(stem(w));
  }
  return out;
}

/** Topics for a rule that was given none: folder/file names from its paths, then content words. At most 6. */
export function deriveTopics(text: string, paths: string[] = []): string[] {
  const out: string[] = [];
  const add = (w: string) => {
    if (w.length >= 4 && !STOP.has(w) && !DERIVE_STOP.has(w) && !out.includes(w) && out.length < 6) out.push(w);
  };
  for (const p of paths) {
    for (const seg of p.split("/").reverse()) {
      if (/[*?{]/.test(seg) || !seg) continue;
      add(stem(seg.replace(/\.[a-z0-9]+$/i, "").toLowerCase()));
    }
  }
  for (const w of text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)) {
    if (w.length >= 4 && !/^\d+$/.test(w)) add(stem(w.replace(/-+$/, "")));
  }
  return out;
}
