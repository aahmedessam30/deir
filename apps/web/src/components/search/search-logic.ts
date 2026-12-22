// The header search without React: the answer of GET /api/search, where each result leads, its second line,
// moving through the list with the arrow keys, and which keys open the search.
import { paths } from '../../lib/paths.js';

export type SearchKind = 'org' | 'project' | 'feature' | 'agent';

export interface SearchHit {
  kind: SearchKind;
  id: string;
  name: string;
  org: string | null;
  org_name: string | null;
  project?: string;
  project_name?: string;
  feature?: string;
  department?: string;
}

export interface SearchGroup {
  kind: SearchKind;
  total: number;
  items: SearchHit[];
}

export interface SearchAnswer {
  query: string;
  groups: SearchGroup[];
}

/** The longest query the server accepts (SEARCH_MAX_QUERY in @deir/core). */
export const MAX_QUERY = 100;

/** Group headings, in English (translated where they are shown). */
export const GROUP_LABEL: Record<SearchKind, string> = {
  org: 'Organizations',
  project: 'Projects',
  feature: 'Features',
  agent: 'Agents',
};

/** The page a result opens. */
export function hitPath(hit: SearchHit): string {
  switch (hit.kind) {
    case 'org':
      return paths.org(hit.id);
    case 'project':
      return paths.project(hit.org, hit.project ?? hit.id);
    case 'feature':
      return paths.feature(hit.org, hit.project ?? '', hit.feature ?? hit.id);
    case 'agent':
      return hit.org ? paths.org(hit.org) : paths.office();
  }
}

/**
 * A result's second line, as parts joined with " / ": where it lives. `standalone` is the word for a project
 * without an organization (passed in already translated).
 */
export function hitSubtitle(hit: SearchHit, standalone: string): string {
  const org = hit.org_name ?? (hit.org === null ? standalone : hit.org);
  switch (hit.kind) {
    case 'org':
      return hit.id;
    case 'project':
      return org;
    case 'feature':
      return `${org} / ${hit.project_name ?? hit.project ?? ''}`;
    case 'agent':
      return hit.department ? `${org} / ${hit.department}` : org;
  }
}

/** Every shown result in order, as the arrow keys walk them. */
export function flatHits(groups: readonly SearchGroup[]): SearchHit[] {
  return groups.flatMap((g) => g.items);
}

/** A stable id for a result's option element. */
export function optionId(base: string, hit: SearchHit): string {
  return `${base}-${hit.kind}-${hit.org ?? '-'}-${hit.project ?? '-'}-${hit.id}`.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** The active row after an arrow key (or Home/End): wraps around; -1 when there is nothing to choose. */
export function moveActive(current: number, key: string, count: number): number {
  if (count <= 0) return -1;
  switch (key) {
    case 'ArrowDown':
      return current < 0 || current >= count - 1 ? 0 : current + 1;
    case 'ArrowUp':
      return current <= 0 ? count - 1 : current - 1;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return Math.min(current, count - 1);
  }
}

/** The parts of an element the shortcut check looks at. */
export interface KeyTarget {
  tagName?: string;
  isContentEditable?: boolean;
  type?: string;
}

const TEXT_INPUTS = new Set(['', 'text', 'search', 'email', 'password', 'url', 'tel', 'number', 'date', 'datetime-local', 'month', 'time', 'week']);

/** True when keys typed now go into a field (so "/" is typed there, not taken by the search). */
export function isTypingTarget(el: KeyTarget | null | undefined): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && TEXT_INPUTS.has((el.type ?? '').toLowerCase());
}

/** The parts of a key press the shortcut check looks at. */
export interface ShortcutKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey?: boolean;
}

/** True when this key press opens the search: Ctrl+K or Cmd+K anywhere, "/" outside a field. */
export function opensSearch(e: ShortcutKey, target: KeyTarget | null | undefined): boolean {
  if (e.altKey) return false;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') return true;
  return e.key === '/' && !e.ctrlKey && !e.metaKey && !isTypingTarget(target);
}
