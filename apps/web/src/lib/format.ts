// Small display helpers shared by screens. Dates, times and numbers follow the chosen language.
import { currentLocale, intlLocale, t as tr } from './i18n';

/** "Sam Carter" -> "SC"; an email -> its first letter. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return (words[0] ?? '?').slice(0, 2).toUpperCase();
  return `${words[0]?.[0] ?? ''}${words[words.length - 1]?.[0] ?? ''}`.toUpperCase();
}

/**
 * The mark of an organization or stack: the first letters of its first words ("Nile Labs" -> "NL",
 * "Northwind" -> "K"). People use initials() (first and last name).
 */
export function orgInitials(name: string, max = 2): string {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return (words[0] ?? '?').slice(0, 1).toUpperCase();
  return words
    .slice(0, max)
    .map((w) => w.slice(0, 1).toUpperCase())
    .join('');
}

/**
 * The name to show for a person. The office already falls back from the name they gave to git's user.name and
 * the OS account's name; when all are empty this is "Boss" ("مدير"), never "Local" and never a god's name.
 */
export function displayName(name: string | null | undefined): string {
  return (name ?? '').trim() || tr('Boss');
}

/** The first name, for greetings ("Good morning, Sam"); "Boss" when there is none. */
export function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] || tr('Boss');
}

/**
 * The local owner's label under their name: "Owner" / "صاحب المكتب". Not t('Owner'): that key is the
 * organization role, which Arabic names differently ("المالك").
 */
export function ownerLabel(): string {
  return currentLocale() === 'ar' ? 'صاحب المكتب' : 'Owner';
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "2 hours ago", "in 6 days", "just now". */
export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = Math.round((t - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 45) return tr('just now');
  const fmt = new Intl.RelativeTimeFormat(intlLocale(), { numeric: 'auto' });
  for (const [unit, secs] of units) if (abs >= secs) return fmt.format(Math.round(diff / secs), unit);
  return fmt.format(Math.round(diff / 60), 'minute');
}

/** A date and time in the reader's locale. */
export function dateTime(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString(intlLocale(), { dateStyle: 'medium', timeStyle: 'short' });
}

/** "Chrome on Windows" from a user agent string (good enough for a sessions list). */
export function describeUserAgent(ua: string | undefined): string {
  if (!ua) return tr('Unknown device');
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : /curl\//.test(ua)
              ? 'curl'
              : tr('A browser');
  const os = /iPhone|iPad/.test(ua)
    ? 'iPhone or iPad'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? tr('{browser} on {os}', { browser, os: os === 'iPhone or iPad' ? tr(os) : os }) : browser;
}

export const ROLE_LABELS = { owner: 'Owner', admin: 'Admin', approver: 'Approver', billing: 'Billing', member: 'Member', viewer: 'Viewer' } as const;
