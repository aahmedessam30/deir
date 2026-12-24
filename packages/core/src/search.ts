// Matching for the dashboard's search box: text folded so case, accents and Arabic diacritics and letter
// variants do not matter, and a score that puts whole-name and start-of-word matches first.

/** The longest query the search accepts, in characters. */
export const SEARCH_MAX_QUERY = 100;

/** Results returned per kind of thing. */
export const SEARCH_PER_GROUP = 5;

/** Results returned when the search is asked for one kind only ("Show all"). */
export const SEARCH_ALL_MAX = 100;

/** The kinds of things the search finds, in the order the results show them. */
export const SEARCH_KINDS = ['org', 'project', 'feature', 'session', 'agent'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

/**
 * Text folded for matching: lower case, accents and Arabic short vowels, shadda and tatweel removed, and the
 * Arabic letters people type interchangeably made one (alef forms, alef maqsura and yeh, teh marbuta and heh,
 * hamza seats). Runs of spaces, dashes and underscores become one space.
 */
export function foldSearchText(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\p{M}\u0640]/gu, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    .replace(/[\s_\-.]+/g, ' ')
    .trim();
}

/**
 * How well a folded query matches some text (already folded): 0 for no match, else higher for better
 * matches: the whole text, its start, the start of a word, anywhere.
 */
export function searchScore(folded: string, query: string): number {
  if (!query || !folded) return 0;
  if (folded === query) return 4;
  if (folded.startsWith(query)) return 3;
  const at = folded.indexOf(query);
  if (at < 0) return 0;
  return folded.lastIndexOf(` ${query}`) >= 0 ? 2 : 1;
}

/** One thing that can be found, with the texts it is found by (the first is its name). */
export interface SearchCandidate<T> {
  kind: SearchKind;
  texts: string[];
  item: T;
}

/** The results of one kind: the best few, and how many matched in all. */
export interface SearchGroup<T> {
  kind: SearchKind;
  total: number;
  items: T[];
}

/**
 * The candidates matching the query, grouped by kind in SEARCH_KINDS order and best first (a match on the
 * name beats one on another text; ties keep the given order). Kinds with no match are left out.
 */
export function rankSearch<T>(candidates: Iterable<SearchCandidate<T>>, rawQuery: string, perGroup = SEARCH_PER_GROUP): SearchGroup<T>[] {
  const query = foldSearchText(rawQuery);
  if (!query) return [];
  const hits = new Map<SearchKind, { item: T; score: number; order: number }[]>();
  let order = 0;
  for (const c of candidates) {
    let best = 0;
    c.texts.forEach((text, i) => {
      const s = searchScore(foldSearchText(text), query);
      // The name counts double, so "Willow" finds the project named Willow before one that only mentions it.
      if (s) best = Math.max(best, i === 0 ? s * 2 : s);
    });
    if (!best) continue;
    const list = hits.get(c.kind) ?? [];
    list.push({ item: c.item, score: best, order: order++ });
    hits.set(c.kind, list);
  }
  return SEARCH_KINDS.filter((k) => hits.has(k)).map((kind) => {
    const list = hits.get(kind)!.sort((a, b) => b.score - a.score || a.order - b.order);
    return { kind, total: list.length, items: list.slice(0, perGroup).map((h) => h.item) };
  });
}
