import { useSyncExternalStore } from 'react';
import { api } from '../lib/api';
import { currentLocale, setLocale, subscribeLocale, type Locale } from '../lib/i18n';

/** Switch the dashboard's language, and tell the office so the agents talk to the human in it too. */
export function chooseLocale(l: Locale): void {
  setLocale(l);
  // Only the workspace owner can change the agents' language; for others this quietly does nothing.
  void api('/api/preferences/language', { method: 'POST', body: { language: l }, quiet401: true }).catch(() => undefined);
}

/** The language on screen (en, ar) and a setter that the agents follow too. */
export function useLocale(): { locale: Locale; setLocale: (l: Locale) => void } {
  const locale = useSyncExternalStore(subscribeLocale, currentLocale, currentLocale);
  return { locale, setLocale: chooseLocale };
}
