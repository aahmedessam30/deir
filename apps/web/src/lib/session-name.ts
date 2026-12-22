// A Claude Code session's name, wherever the dashboard shows one: the title Claude Code gives it, else its
// feature, else "<folder> · <start time>" (with a short suffix when several sessions share both). A session
// is a context, not a person: its name shows on its tab, in the sessions board and the feed, and as a short
// tag under the agents working in it; never as someone at a desk.
import { intlLocale, t } from './i18n.js';

export interface NamedSession {
  id: string;
  name?: string | undefined;
  feature?: string | undefined;
  cwd?: string | undefined;
  started_at?: string | undefined;
  /** Set by withFallbackSuffixes: tells apart sessions whose fallback names would be the same. */
  dup?: string | undefined;
}

/** The last part of a folder path, either slash. */
function folderName(cwd: string | undefined): string {
  return (cwd ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
}

/** The start time as hours and minutes in the current language ("" for no time). */
function startTime(at: string | undefined): string {
  const ms = Date.parse(at ?? '');
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
}

/** The name of a session nobody named and with no feature: "<folder> · 14:05", from where and when it started. */
export function fallbackSessionName(c: NamedSession): string {
  const where = folderName(c.cwd) || t('Session');
  const when = startTime(c.started_at);
  const base = when ? t('{where} · {time}', { where, time: when }) : t('{where} · {id}', { where, id: c.id.slice(0, 6) });
  return c.dup ? `${base} · ${c.dup}` : base;
}

export function sessionName(c: NamedSession): string {
  return c.name || c.feature || fallbackSessionName(c);
}

/**
 * The sessions with a `dup` suffix (the start of their id) where two or more would get the same fallback
 * name: no name, no feature, the same folder and the same minute.
 */
export function withFallbackSuffixes<C extends NamedSession>(cards: C[]): C[] {
  const keyOf = (c: C) => (c.name || c.feature ? '' : `${folderName(c.cwd)}|${(c.started_at ?? '').slice(0, 16)}`);
  const count = new Map<string, number>();
  for (const c of cards) {
    const k = keyOf(c);
    if (k) count.set(k, (count.get(k) ?? 0) + 1);
  }
  return cards.map((c) => ((count.get(keyOf(c)) ?? 0) > 1 ? { ...c, dup: c.id.slice(0, 4) } : c));
}

const SHORT_MAX = 10;
const cut = (s: string, n = SHORT_MAX) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * A session's short name, for the small tags under an agent: the part before " · " ("SF · Support Center"
 * -> "SF"), else a leading code in capitals ("OPS Release 1.3" -> "OPS"), else the name cut short. A session
 * with no name and no feature shows its start time (with its suffix when it has one).
 */
export function shortSessionName(c: NamedSession): string {
  const full = (c.name || c.feature || '').trim();
  if (!full) {
    const when = startTime(c.started_at);
    return when ? (c.dup ? `${when} · ${c.dup}` : when) : cut(fallbackSessionName(c));
  }
  const head = full.split(/\s+[·•|–—-]\s+|:\s+/)[0]?.trim() ?? '';
  if (head && head !== full) return cut(head);
  const code = /^([A-Z][A-Z0-9]{1,5})(?=[\s:_/-]|$)/.exec(full)?.[1];
  return code ?? cut(full);
}
