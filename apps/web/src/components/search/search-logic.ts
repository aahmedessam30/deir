// The header search without React: the answer of GET /api/search, where each result leads, its second line,
// moving through the list with the arrow keys, and which keys open the search.
import { paths } from '../../lib/paths.js';

export type SearchKind = 'org' | 'project' | 'feature' | 'session' | 'agent';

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
  /** For an agent: a project of its organization, where the office shows it. */
  office_project?: string;
  /** For a session: whether it has a name in Claude Code (else `name` is its project's), its start, its state. */
  named?: boolean;
  started_at?: string;
  status?: 'working' | 'idle';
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
  session: 'Sessions',
  agent: 'Agents',
};

/** The office, on a project, following one session or showing one agent. */
function officePath(org: string | null, project: string | undefined, focus: { session?: string; agent?: string }): string {
  const q = new URLSearchParams();
  if (org) q.set('org', org);
  if (project) q.set('project', project);
  if (focus.session) q.set('session', focus.session);
  if (focus.agent) q.set('agent', focus.agent);
  return `${paths.office()}?${q.toString()}`;
}

/** The page a result opens. */
export function hitPath(hit: SearchHit): string {
  switch (hit.kind) {
    case 'org':
      return paths.org(hit.id);
    case 'project':
      return paths.project(hit.org, hit.project ?? hit.id);
    case 'feature':
      return paths.feature(hit.org, hit.project ?? '', hit.feature ?? hit.id);
    case 'session':
      return officePath(hit.org, hit.project, { session: hit.id });
    case 'agent':
      return officePath(hit.office_project ? hit.org : null, hit.office_project, { agent: hit.id });
  }
}

/** Hours and minutes of a time, as the clock shows them here ("09:05"); empty for a bad time. */
export function clockTime(iso: string | undefined, locale?: string): string {
  const d = new Date(iso ?? '');
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** A result's name: a session without a name in Claude Code shows as its project and the time it started. */
export function hitTitle(hit: SearchHit, locale?: string): string {
  if (hit.kind !== 'session' || hit.named) return hit.name;
  const at = clockTime(hit.started_at, locale);
  return at ? `${hit.project_name ?? hit.name} · ${at}` : hit.project_name ?? hit.name;
}

/**
 * A result's second line, as parts joined with " / ": where it lives. `standalone` is the word for a project
 * without an organization and `status` a session's state (both passed in already translated).
 */
export function hitSubtitle(hit: SearchHit, standalone: string, status: (s: 'working' | 'idle') => string = (s) => s): string {
  const org = hit.org_name ?? (hit.org === null ? standalone : hit.org);
  switch (hit.kind) {
    case 'org':
      return hit.id;
    case 'project':
      return org;
    case 'feature':
      return `${org} / ${hit.project_name ?? hit.project ?? ''}`;
    case 'session':
      return `${hit.project_name ?? hit.project ?? ''} / ${status(hit.status ?? 'idle')}`;
    case 'agent':
      return hit.department ? `${org} / ${hit.department}` : org;
  }
}

/** One row of the list: a result, or the way to a kind's whole list and back. */
export type SearchRow = { type: 'hit'; hit: SearchHit } | { type: 'all'; kind: SearchKind; total: number } | { type: 'back' };

/** Every row in order, as the arrow keys walk them. `only` is the kind whose whole list is shown. */
export function searchRows(groups: readonly SearchGroup[], only: SearchKind | null): SearchRow[] {
  const rows: SearchRow[] = only ? [{ type: 'back' }] : [];
  for (const g of groups) {
    for (const hit of g.items) rows.push({ type: 'hit', hit });
    if (!only && g.total > g.items.length) rows.push({ type: 'all', kind: g.kind, total: g.total });
  }
  return rows;
}

/** The row chosen when results arrive: the best result; -1 when there is none. */
export function firstHit(rows: readonly SearchRow[]): number {
  return rows.findIndex((r) => r.type === 'hit');
}

/** A stable id for a row's option element. */
export function rowId(base: string, row: SearchRow): string {
  if (row.type === 'hit') return optionId(base, row.hit);
  return row.type === 'all' ? `${base}-all-${row.kind}` : `${base}-back`;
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
