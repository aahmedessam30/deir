// A list of recent events: time, who did what, and where.
import { Link } from 'react-router';
import { paths } from '../../lib/paths';
import { relativeTime } from '../../lib/format';
import { intlLocale, t } from '../../lib/i18n';
import type { ActivityEvent } from './api';
import { eventActor, eventText, eventWaits } from './events';
import { clock, whereLabel } from './ui';
import { ScrollBox, ShowMore, useStepped } from '../ui/scroll';

/** The local day of a time, as YYYY-MM-DD. */
function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "Today", "Yesterday", or the weekday and date in the reader's language. */
function dayLabel(iso: string, now = new Date()): string {
  const key = dayKey(iso);
  if (key === dayKey(now.toISOString())) return t('Today');
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (key === dayKey(y.toISOString())) return t('Yesterday');
  return new Date(iso).toLocaleDateString(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long', ...(new Date(iso).getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/**
 * Newest first, in its own scroll box (a long history never stretches the card), 50 rows at a time.
 * byDay: a heading for each day (Today, Yesterday, then the date).
 */
export function ActivityList({ events, showWhere = true, byDay = false }: { events: ActivityEvent[]; showWhere?: boolean; byDay?: boolean }) {
  const { shown, rest, more } = useStepped(events);
  return (
    <ScrollBox size="list" label={t('Events, scrolls')} bleed>
    <ul className="m-0 list-none p-0">
      {shown.map((e, i) => [
        byDay && (i === 0 || dayKey(shown[i - 1]!.at) !== dayKey(e.at)) ? (
          <li key={`day-${dayKey(e.at)}`} className="sticky top-0 z-[1] bg-surface pb-1.5 pt-3 text-xs font-semibold uppercase tracking-[0.05em] text-muted first:pt-0">
            {dayLabel(e.at)}
          </li>
        ) : null,
        <li key={`${e.at}-${e.project}-${i}`} className="grid grid-cols-[56px_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 border-t border-line py-[11px] sm:grid-cols-[56px_minmax(0,1fr)_minmax(0,auto)]">
          <time dateTime={e.at} title={relativeTime(e.at)} className="font-mono text-xs text-muted">
            {clock(e.at)}
          </time>
          {/* A long file path breaks anywhere rather than run past the card on a phone. */}
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <b className="font-semibold">{eventActor(e)}</b> {eventText(e)}
          </span>
          {showWhere ? (
            <span className="col-start-2 text-[13px] text-muted sm:col-start-3 sm:text-end">
              {e.feature ? (
                <Link to={paths.feature(e.company, e.project, e.feature)} className="text-muted no-underline hover:text-ink">
                  {whereLabel(e.org_name, e.project)}
                </Link>
              ) : (
                whereLabel(e.org_name, e.project)
              )}
              {eventWaits(e) ? <span className="text-gold-ink"> · {t('waits on you')}</span> : null}
            </span>
          ) : null}
        </li>,
      ])}
      <ShowMore as="li" rest={rest} more={more} />
    </ul>
    </ScrollBox>
  );
}
