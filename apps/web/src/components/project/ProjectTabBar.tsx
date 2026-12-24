// The tab bar under the project's title. Each tab is a link to its own page (so the back button and "open in
// a new tab" work), marked with aria-current; the underline style of the Communications page.
import { Link } from 'react-router';
import type { ProjectOverview } from '../work/api';
import { CountBubble } from '../ui/badge';
import { cn } from '../../lib/cn';
import { formatNumber, t } from '../../lib/i18n';
import { PROJECT_TABS, projectTabPath, tabSigns, type ProjectTab } from './project-tabs';

export function ProjectTabBar({ data, org, project, active }: { data: ProjectOverview; org: string | null; project: string; active: ProjectTab }) {
  const signs = tabSigns(data);
  return (
    <nav aria-label={t('Project sections')} className="-mt-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
      <ul className="m-0 flex min-w-max list-none items-end gap-6 p-0">
        {PROJECT_TABS.map((tab) => {
          const current = tab.id === active;
          return (
            <li key={tab.id}>
              <Link
                to={projectTabPath(org, project, tab.id)}
                aria-current={current ? 'page' : undefined}
                className={cn(
                  '-mb-px flex min-h-11 items-center gap-2 border-b-2 px-1 text-[15px] no-underline',
                  current ? 'border-lapis font-semibold text-ink' : 'border-transparent font-medium text-muted hover:text-ink',
                )}
              >
                {t(tab.label)}
                {tab.id === 'overview' && signs.waiting ? (
                  <>
                    <CountBubble count={signs.waiting} className="ms-0" />
                    <span className="sr-only">{t('Waiting on you: {n}', { n: formatNumber(signs.waiting) })}</span>
                  </>
                ) : null}
                {tab.id === 'team' ? (
                  <span className="font-mono text-xs font-normal text-muted" title={t('Agents switched on')}>
                    {formatNumber(signs.agentsOn)}
                    <span className="sr-only"> {t('Agents switched on')}</span>
                  </span>
                ) : null}
                {tab.id === 'settings' && signs.settingsWaits ? (
                  <>
                    <span aria-hidden="true" className="size-[7px] rounded-full bg-gold" />
                    <span className="sr-only">{t('a choice waits on you')}</span>
                  </>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
