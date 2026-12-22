// The session tabs over the floor on one row: which tabs show and which go behind "+N more". Pure functions
// (no DOM), so the tests check them; the component measures the tabs and calls these.

/** Working sessions first (live ones), then the rest, each group in its given order. */
export function orderTabs<T extends { status: string; live: boolean }>(cards: readonly T[]): T[] {
  const working = (c: T) => c.status === 'working' && c.live;
  return [...cards.filter(working), ...cards.filter((c) => !working(c))];
}

/**
 * How many tabs (in order, with these widths) fit in `available` pixels, `gap` apart. When not all of them
 * fit, room is kept for the "+N more" button (`moreWidth`). Never negative.
 */
export function fitCount(widths: readonly number[], available: number, moreWidth: number, gap: number): number {
  const total = widths.reduce((s, w, i) => s + w + (i ? gap : 0), 0);
  if (total <= available) return widths.length;
  let used = moreWidth;
  let n = 0;
  for (const w of widths) {
    const next = used + gap + w;
    if (next > available) break;
    used = next;
    n += 1;
  }
  return n;
}

/**
 * The tabs on the row and the ones in the "+N more" list. The selected session always stays on the row:
 * when it would be hidden it takes the last place (with no place at all, it stays in the list).
 */
export function splitTabs(ids: readonly string[], fit: number, selected: string): { shown: string[]; rest: string[] } {
  const n = Math.max(0, Math.min(fit, ids.length));
  let shown = ids.slice(0, n);
  if (n > 0 && ids.includes(selected) && !shown.includes(selected)) shown = [...shown.slice(0, n - 1), selected];
  return { shown, rest: ids.filter((id) => !shown.includes(id)) };
}

/** The "+N more" list filtered by what was typed (any part of the name or the status, case ignored). */
export function filterTabs<T>(items: readonly T[], query: string, text: (item: T) => string): T[] {
  const q = query.trim().toLowerCase();
  return q ? items.filter((i) => text(i).toLowerCase().includes(q)) : [...items];
}
