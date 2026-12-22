// Notices in the inbox: things that happened for you, with nothing to decide. A session's turn came and it
// took the heavy lock by itself, or a session stopped while holding it and the lock freed itself. Read ones
// are hidden ("Mark as read" remembers the time in this browser). On a server: a linked laptop decided an
// approval you had decided differently, and its decision stands (its agents had acted on it already).
import { ScrollBox } from '../ui/scroll';
import { Bell, Lock } from 'lucide-react';
import { useState } from 'react';
import { useLiveReload } from '../work/ui';
import { useApi } from '../../hooks/useApi';
import { api } from '../../lib/api';
import { dateTime, relativeTime } from '../../lib/format';
import { t, tp } from '../../lib/i18n';
import { Button } from '../ui/button';
import { heavyWhat } from '../../lib/event-words';

export interface Notice {
  id: string;
  at: string;
  kind: 'heavy.turn' | 'heavy.freed' | 'approval.overridden';
  company: string | null;
  project: string;
  project_name: string;
  label: string;
  /** The name of the session that held the lock, when it has one. */
  session_name?: string | null;
  command: string;
  what: string | null;
  waited_since: string | null;
  reason: string | null;
  feature: string | null;
  /** approval.overridden: the approval, both decisions, and whose laptop. */
  approval_id?: string;
  laptop_decision?: string;
  device?: string;
  person?: string;
}

const KEY = 'deir.notices.seen';
const seenAt = () => {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
};

export function Notices() {
  const { data, reload } = useApi(() => api<Notice[]>('/api/notices'), []);
  useLiveReload(reload, (e) => e.type.startsWith('heavy.'));
  const [seen, setSeen] = useState(seenAt);
  const fresh = (data ?? []).filter((n) => n.at > seen);
  if (!fresh.length) return null;
  const markRead = () => {
    const now = new Date().toISOString();
    try {
      localStorage.setItem(KEY, now);
    } catch {
      // not remembered without storage
    }
    setSeen(now);
  };
  return (
    <section aria-labelledby="notices-head" className="flex flex-col gap-2 rounded-card border border-line bg-surface p-4">
      <h2 id="notices-head" className="m-0 flex items-center gap-2 font-sans text-base font-semibold">
        <Bell className="size-4 text-lapis" aria-hidden="true" />
        {tp(fresh.length, '{n} notice', '{n} notices')}
        <Button size="sm" className="ms-auto" onClick={markRead}>{t('Mark as read')}</Button>
      </h2>
      <ScrollBox size="short" label={t('Notices, scrolls')}>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {fresh.map((n) => {
          const mins = n.waited_since ? Math.max(1, Math.round((Date.parse(n.at) - Date.parse(n.waited_since)) / 60_000)) : 0;
          return (
            <li key={n.id} className="flex items-start gap-2.5 rounded-btn bg-band px-3 py-2 text-[13px]">
              <Lock className="mt-0.5 size-4 flex-none text-gold-ink" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="m-0 font-semibold">
                  {n.kind === 'approval.overridden'
                    ? t("{person}'s laptop ({device}) decided {approval} differently: {decision}. The laptop's decision stands.", {
                        person: n.person ?? '',
                        device: n.device ?? '',
                        approval: n.approval_id ?? '',
                        decision: n.laptop_decision === 'approved' ? t('approved') : t('rejected'),
                      })
                    : n.kind === 'heavy.turn'
                    ? t('{who}: its turn came, and it took the heavy lock by itself to run {what}.', { who: n.session_name || n.label, what: heavyWhat(n.what ?? 'other') })
                    : t('{who} stopped while holding the heavy lock, so the lock freed itself.', { who: n.session_name || n.label })}
                </p>
                <p className="m-0 text-muted">
                  {n.kind === 'heavy.turn' ? tp(mins, 'It waited {n} minute.', 'It waited {n} minutes.') + ' ' : ''}
                  {t('Project {project}.', { project: n.project_name })}{' '}
                  <time dateTime={n.at} title={dateTime(n.at)}>{relativeTime(n.at)}</time>
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      </ScrollBox>
    </section>
  );
}
