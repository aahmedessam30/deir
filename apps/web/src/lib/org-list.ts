// The organizations opened last on this browser, and the order lists of organizations show them in: the
// switcher beside a page's title, the sidebar and Add project.

export interface OrgOption {
  id: string;
  name: string;
  git_owner?: string | null;
}

const RECENT_KEY = 'deir:recent-orgs';
/** How many opened organizations are remembered, and how many of them the sidebar and the switcher show. */
const REMEMBERED = 20;
export const RECENT_SHOWN = 5;

/** The organizations opened last on this browser, newest first. */
export function recentOrgs(): string[] {
  try {
    const v = JSON.parse(globalThis.localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, REMEMBERED) : [];
  } catch {
    return [];
  }
}

/** Remember an organization as just opened; returns the new list. */
export function rememberOrg(id: string): string[] {
  const next = [id, ...recentOrgs().filter((x) => x !== id)].slice(0, REMEMBERED);
  try {
    globalThis.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // private mode: nothing to remember
  }
  return next;
}

/** The organization a page is about: /orgs/<id>/..., /team?org=<id> or /members?org=<id>. */
export function orgOfPage(pathname: string, search: string): string | null {
  const m = /^\/orgs\/([^/]+)/.exec(pathname);
  if (m?.[1]) return m[1] === 'new' ? null : decodeURIComponent(m[1]);
  return pathname === '/team' || pathname === '/members' ? new URLSearchParams(search).get('org') : null;
}

/** The organizations opened last first, then the others by name. */
export function recentFirst<O extends OrgOption>(orgs: O[], recent: string[]): { recent: O[]; rest: O[] } {
  const opened = recent.flatMap((id) => orgs.find((o) => o.id === id) ?? []).slice(0, RECENT_SHOWN);
  return { recent: opened, rest: orgs.filter((o) => !opened.includes(o)).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The organizations whose name, id or git owner has the text, by name. */
export function matchOrgs<O extends OrgOption>(orgs: O[], text: string): O[] {
  const needle = text.trim().toLowerCase();
  return orgs.filter((o) => [o.name, o.id, o.git_owner ?? ''].some((s) => s.toLowerCase().includes(needle))).sort((a, b) => a.name.localeCompare(b.name));
}
