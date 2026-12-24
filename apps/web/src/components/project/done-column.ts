// The features board's Done column: the items done last, newest first, with the rest behind "Show all".

/** How many done items the column shows before "Show all". */
export const DONE_SHOWN = 10;

/** The done items newest first by when they were done (the last change for one without that time), and how many are hidden. */
export function doneColumn<T extends { done_at?: string | null; updated_at: string }>(items: T[], showAll: boolean): { shown: T[]; hidden: number } {
  const at = (f: T) => f.done_at ?? f.updated_at;
  const sorted = [...items].sort((a, b) => at(b).localeCompare(at(a)));
  const shown = showAll ? sorted : sorted.slice(0, DONE_SHOWN);
  return { shown, hidden: sorted.length - shown.length };
}
