// The human's preferences for how the agents talk to them, one document per DEIR_HOME in the database
// (settings key "preferences"; the old DEIR_HOME/preferences.json is imported once):
// { language: "en" | "ar", persona: boolean, sessions: {...} }.
// sessions holds this machine's session rules: whether merged sessions are cleaned up by a button or
// automatically, and the optional Deir connector (off by default). Sessions are never limited by RAM: only the
// heavy step waits, for the heavy lock (heavy-lock.ts).
// The office's language switch writes the language; "deir prefs" writes both. SessionStart reads them,
// so a new session follows them (a running one at its next start).
import path from 'node:path';
import { readSetting, writeSetting } from './db/settings.js';

export type Language = 'en' | 'ar';

export interface SessionPrefs {
  /** After a PR is merged: "button" (default, the board offers Clean up) or "auto" (the office does it). */
  cleanup: 'button' | 'auto';
  /** The Deir connector (MCP) for other tools. Off by default. */
  connector: boolean;
}

export const DEFAULT_SESSION_PREFS: SessionPrefs = { cleanup: 'button', connector: false };

export interface Preferences {
  /** The language of everything the agents say to the human (briefs, reports, questions). Default en. */
  language: Language;
  /** Horus introduces himself once and relayed messages carry the agent's name and role. Default on. */
  persona: boolean;
  sessions: SessionPrefs;
  /**
   * What the person at this machine asked to be called (local mode). Asked once at install or on the first
   * visit; empty falls back to git's user.name, then the OS display name (identity.ts), then "Boss".
   */
  name: string;
  /** True once the office asked for the name (saved or left empty). */
  name_asked: boolean;
  /** The color of their initials avatar in the dashboard. */
  avatar_color: AvatarColor;
}

export const AVATAR_COLORS = ['gold', 'lapis', 'faience', 'malachite', 'ochre'] as const;
export type AvatarColor = (typeof AVATAR_COLORS)[number];
export const isAvatarColor = (v: unknown): v is AvatarColor => typeof v === 'string' && (AVATAR_COLORS as readonly string[]).includes(v);

export const DEFAULT_PREFERENCES: Preferences = { language: 'en', persona: true, sessions: { ...DEFAULT_SESSION_PREFS }, name: '', name_asked: false, avatar_color: 'gold' };

/** A name as stored: trimmed, one line, at most 60 characters. */
export function cleanName(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

function parseSessionPrefs(v: unknown): SessionPrefs {
  const r = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  return {
    cleanup: r.cleanup === 'auto' ? 'auto' : 'button',
    connector: r.connector === true,
  };
}

/** The old preferences file, imported once into the database. */
export function preferencesFile(home: string): string {
  return path.join(home, 'preferences.json');
}

export function readPreferences(home: string): Preferences {
  try {
    const raw = readSetting(home, 'preferences', preferencesFile(home)) as Partial<Preferences> | undefined;
    if (!raw || typeof raw !== 'object') throw new Error('no preferences yet');
    return {
      language: raw.language === 'ar' ? 'ar' : 'en',
      persona: raw.persona !== false,
      sessions: parseSessionPrefs(raw.sessions),
      name: cleanName(raw.name),
      name_asked: raw.name_asked === true,
      avatar_color: isAvatarColor(raw.avatar_color) ? raw.avatar_color : 'gold',
    };
  } catch {
    return { ...DEFAULT_PREFERENCES, sessions: { ...DEFAULT_SESSION_PREFS } };
  }
}

export function writePreferences(home: string, patch: Omit<Partial<Preferences>, 'sessions'> & { sessions?: Partial<SessionPrefs> }): Preferences {
  const prev = readPreferences(home);
  const next: Preferences = { ...prev, ...patch, sessions: parseSessionPrefs({ ...prev.sessions, ...(patch.sessions ?? {}) }), name: cleanName(patch.name ?? prev.name) };
  if (!isAvatarColor(next.avatar_color)) throw new Error(`avatar color must be one of ${AVATAR_COLORS.join(', ')}`);
  if (next.language !== 'en' && next.language !== 'ar') throw new Error(`language must be en or ar, not "${String(next.language)}"`);
  writeSetting(home, 'preferences', next, preferencesFile(home));
  return next;
}

/** The lines SessionStart adds for the main session: language and persona. */
export function preferenceLines(p: Preferences, chief?: { name: string; company: string }, owner = p.name): string[] {
  const lines: string[] = [];
  if (p.language === 'ar') {
    lines.push(
      'Language: the human chose Arabic. Everything you say to the human is in Arabic (Egyptian Arabic is welcome; keep technical terms such as PR, branch, commit, API, migration in English): the lane line, briefs, questions, approval requests, reports and summaries. Files the agents work from (spec.md, plan.md, code, commit messages) stay in English unless the human asks otherwise. Approval replies in either language count.',
    );
  }
  if (owner) lines.push(`The human's name is ${owner}; address them by their first name when you greet them.`);
  if (p.persona && chief) {
    lines.push(
      `Persona: introduce yourself once per session, in one short line at the start of your first reply (for example "${p.language === 'ar' ? `أنا ${chief.name}، رئيس الفريق في ${chief.company}.` : `I'm ${chief.name}, chief of staff at ${chief.company}.`}"). When you pass on what a subagent did or asks, start that part with its signature, "<Name> · <Role>:" (for example "Ptah · Backend builder:"). No role-play beyond the names: no greetings, no flavour text, no first person for other agents.`,
    );
  }
  return lines;
}
