// English and Arabic. The language is "en" or "ar", remembered in localStorage (default: the browser's,
// when it prefers Arabic). It sets lang and dir on <html>, so Arabic gets the right-to-left layout and the
// Arabic font. Texts are written in English in the code and translated with t(); the Arabic dictionary is
// keyed by the English text (src/i18n/ar/*.ts). A missing translation shows the English text.
//
//   t('Approvals')                              -> "الموافقات"
//   t('{name} is waiting on you', { name })    -> placeholders in braces
//   tp(n, '{n} agent', '{n} agents')            -> plural, with Arabic's six forms in the dictionary
//   t('Fix|kind')                               -> "Fix" in English; the "|kind" keeps it apart from another
//                                                  "Fix" that Arabic words differently
//
// In Arabic every Latin run of a sentence (a name, "PR #7", "$0.42", a command in quotes) is wrapped in a
// first-strong isolate (U+2068 ... U+2069), so its punctuation and numbers stay with it and it cannot break
// the right-to-left reading order. A whole run is one isolate: isolating "PR" and "7" apart would read "7# PR".
import { AR } from '../i18n/ar/index.js';

// The browser bits, typed loosely so this module also loads in node (the office engine tests).
const g = globalThis as unknown as {
  localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  navigator?: { language?: string; languages?: readonly string[] };
  document?: { documentElement: { lang: string; dir: string } };
};

export type Locale = 'en' | 'ar';
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>>;
export type Dictionary = Record<string, string | PluralForms>;

const KEY = 'deir.lang';
const listeners = new Set<() => void>();
let locale: Locale = 'en';

function readLocale(): Locale {
  try {
    const v = g.localStorage?.getItem(KEY);
    if (v === 'ar' || v === 'en') return v;
  } catch {
    // storage disabled
  }
  const langs = g.navigator?.languages ?? (g.navigator?.language ? [g.navigator.language] : []);
  return langs.some((l: string) => /^ar\b/i.test(l)) ? 'ar' : 'en';
}

function apply(): void {
  const root = g.document?.documentElement;
  if (root) {
    root.lang = locale;
    root.dir = locale === 'ar' ? 'rtl' : 'ltr';
  }
  for (const l of listeners) l();
}

/** Call once before the first render. */
export function initLocale(): void {
  locale = readLocale();
  apply();
}

export function currentLocale(): Locale {
  return locale;
}

export function setLocale(next: Locale): void {
  locale = next;
  try {
    g.localStorage?.setItem(KEY, next);
  } catch {
    // not remembered when storage is disabled
  }
  apply();
}

export function subscribeLocale(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The Intl locale for numbers and dates. Arabic keeps Western digits (0-9), as in most Egyptian software. */
export function intlLocale(l: Locale = locale): string {
  return l === 'ar' ? 'ar-EG-u-nu-latn' : 'en';
}

function fill(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

const FSI = '\u2068';
const PDI = '\u2069';
/**
 * A Latin run: from a Latin letter (or $ # @ < or an opening quote) to the last Latin letter, digit, closing
 * quote, > or % before the next Arabic letter or bracket. Brackets stay outside, so "(MCP)" keeps its mirrored pair.
 */
const LATIN_RUN = /[A-Za-z$#@<"'`][^\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u2068\u2069()[\]{}]*[A-Za-z0-9>"'`%]|[A-Za-z]/g;

const PLACEHOLDER_OR_RUN = new RegExp(`\\{\\w+\\}|${LATIN_RUN.source}`, 'g');

/** Wrap every Latin run of an Arabic text in an isolate. Text without Arabic letters is returned as it is. */
export function isolateLatin(text: string): string {
  if (!/[\u0600-\u06FF]/.test(text)) return text;
  // A {placeholder} left for rich() to fill with an element stays as it is, or rich() cannot find it.
  return text.replace(PLACEHOLDER_OR_RUN, (run) => (run.startsWith('{') ? run : FSI + run + PDI));
}

let dict: Dictionary = AR;

/** For tests: another dictionary. */
export function setDictionary(d: Dictionary): void {
  dict = d;
}

/** Translate an English text (with {placeholders}) into the current language. */
export function t(en: string, vars?: Record<string, string | number>): string {
  if (locale === 'en') return fill(shown(en), vars);
  const hit = dict[en];
  return isolateLatin(fill(typeof hit === 'string' ? hit : shown(en), vars));
}

/** The English text without its "|context" part. */
function shown(en: string): string {
  const bar = en.indexOf('|');
  return bar < 0 ? en : en.slice(0, bar);
}

/** A count with its noun: English one/other, Arabic's plural forms from the dictionary (keyed by `other`). */
export function tp(n: number, one: string, other: string, vars?: Record<string, string | number>): string {
  const all = { n: formatNumber(n), ...(vars ?? {}) };
  if (locale === 'en') return fill(n === 1 ? one : other, all);
  const hit = dict[other];
  if (typeof hit === 'object') {
    const rule = new Intl.PluralRules('ar').select(n);
    const text = hit[rule] ?? hit.other;
    if (text) return isolateLatin(fill(text, all));
  }
  return isolateLatin(fill(typeof hit === 'string' ? hit : n === 1 ? one : other, all));
}

export function formatNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(intlLocale(), opts).format(n);
}

/** Every English text the dictionary has, for coverage checks. */
export function dictionaryKeys(): string[] {
  return Object.keys(dict);
}
