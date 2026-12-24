import { currentLocale, t } from './i18n.js';

/** A department's name in the current language: its own Arabic name (one the organization added), or the translation of a built-in one. */
export function departmentName(d: { name: string; name_ar?: string | undefined }): string {
  if (!d.name_ar) return t(d.name);
  return currentLocale() === 'ar' ? d.name_ar : d.name;
}
