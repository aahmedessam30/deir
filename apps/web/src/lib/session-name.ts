// A Claude Code session's name, wherever the dashboard shows one: the title Claude Code gives it, else its
// feature, else the start of its id.
import { t } from './i18n.js';

export function sessionName(c: { id: string; name?: string | undefined; feature?: string | undefined }): string {
  return c.name || c.feature || t('Session {id}', { id: c.id.slice(0, 6) });
}
