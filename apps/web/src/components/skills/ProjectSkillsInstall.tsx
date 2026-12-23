// The Skills page's list of one project's skills: each skill Deir can fetch for it, installed, new, to update
// or in a pull request, with its source and version and the agents that use it. Filter by status, tick the
// ones waiting and install them in the same panel as the project page. A row opens its details: the
// capability it serves, its pinned version, content hash and scan, and the swap.
import { Fragment, useCallback, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useApi } from '../../hooks/useApi';
import { formatNumber, t, tp } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import { cn } from '../../lib/cn';
import { workApi, type SkillInstallItem, type SkillInstallJob } from '../work/api';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { FormMessage } from '../ui/input';
import { ScrollBox } from '../ui/scroll';
import { AgentChips, InstallSkillsPanel, InstallStatus, installToast, installProblems, ProblemLine, SourceLine, waiting } from './InstallSkills';

type Filter = 'all' | 'installed' | 'waiting';

export function ProjectSkillsInstall({ org, project, details }: { org: string | null; project: string; details: (item: SkillInstallItem) => ReactNode }) {
  const { data, error, reload } = useApi(() => workApi.skillsCard(org, project), [org, project]);
  const [filter, setFilter] = useState<Filter>('all');
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const [problems, setProblems] = useState<string | null>(null);
  const items = data?.install.items ?? [];
  const finished = useCallback(
    (job: SkillInstallJob) => {
      setPanel(false);
      toast(installToast(job, project));
      setPicked(null);
      setProblems(installProblems(job, items));
      reload();
    },
    [items, project, reload],
  );
  if (!data) return error ? <FormMessage kind="error">{error}</FormMessage> : null;

  const install = data.install;
  const waitingItems = items.filter(waiting);
  const chosen = picked ?? new Set(waitingItems.map((i) => i.id));
  const shown = items.filter((i) => (filter === 'all' ? true : filter === 'installed' ? i.status === 'installed' : i.status !== 'installed'));
  const count = waitingItems.filter((i) => chosen.has(i.id)).length;
  const chips: [Filter, string][] = [
    ['all', t('All {n}', { n: formatNumber(items.length) })],
    ['installed', t('Installed {n}', { n: formatNumber(items.filter((i) => i.status === 'installed').length) })],
    ['waiting', t('Waiting {n}', { n: formatNumber(items.filter((i) => i.status !== 'installed').length) })],
  ];

  return (
    <Card className="gap-0 p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-lapis-bg/60 px-5 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="m-0 font-sans text-base font-semibold">{t('This project’s skills')}</h2>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Show')}>
            {chips.map(([f, label]) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={cn(
                  'cursor-pointer rounded-full border px-3 py-1 text-[13px] font-semibold',
                  filter === f ? 'border-lapis bg-lapis text-on-lapis' : 'border-line-strong bg-surface text-ink-2 hover:bg-band',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {install.can_install && waitingItems.length ? (
          <Button variant="primary" size="sm" disabled={!count || !!install.running} onClick={() => setPanel(true)}>
            {tp(count, 'Install selected ({n})', 'Install selected ({n})')}
          </Button>
        ) : null}
      </div>
      {install.pr ? (
        <p className="m-0 border-b border-line px-5 py-2.5 text-[13px] text-ink-2">
          {t('Some skills wait in an open pull request: they arrive when you merge and pull.')}{' '}
          <a href={install.pr.url} target="_blank" rel="noreferrer" className="font-semibold">
            {t('Open')}
          </a>
        </p>
      ) : null}
      {problems ? (
        <div className="px-5 pt-3">
          <FormMessage kind="error">
            <span className="whitespace-pre-line">{problems}</span>
          </FormMessage>
        </div>
      ) : null}
      <ScrollBox size="feed" label={t('This project’s skills, scrolls')}>
      <div role="table" aria-label={t('This project’s skills')} className="px-5 pb-2">
        <div role="row" className="sticky top-0 z-[1] hidden bg-surface grid-cols-[24px_minmax(0,1.3fr)_110px_minmax(0,1.4fr)_minmax(90px,auto)_24px] gap-3 border-b border-line py-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted md:grid">
          <span role="columnheader" />
          <span role="columnheader">{t('Skill')}</span>
          <span role="columnheader">{t('Status')}</span>
          <span role="columnheader">{t('Source and version')}</span>
          <span role="columnheader">{t('Agents')}</span>
          <span role="columnheader" />
        </div>
        {shown.length ? null : <p className="m-0 py-6 text-center text-sm text-muted">{filter === 'waiting' ? t('Every skill here is installed.') : t('No skill here yet.')}</p>}
        {shown.map((i) => {
          const isOpen = open === i.id;
          const box = `row-${i.id}`;
          return (
            <Fragment key={i.id}>
              <div
                role="row"
                className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-b border-line py-2.5 md:grid-cols-[24px_minmax(0,1.3fr)_110px_minmax(0,1.4fr)_minmax(90px,auto)_24px]"
              >
                <span role="cell">
                  {waiting(i) && install.can_install ? (
                    <input
                      id={box}
                      type="checkbox"
                      className="size-4 accent-[var(--color-lapis)]"
                      checked={chosen.has(i.id)}
                      aria-label={t('Install {name}', { name: i.names.join(', ') })}
                      onChange={(e) => {
                        const next = new Set(chosen);
                        if (e.target.checked) next.add(i.id);
                        else next.delete(i.id);
                        setPicked(next);
                      }}
                    />
                  ) : null}
                </span>
                <span role="cell" className="flex min-w-0 flex-col">
                  <b className="font-semibold [overflow-wrap:anywhere]" dir="ltr">
                    {i.names.join(', ')}
                  </b>
                  <span className="text-xs text-muted [overflow-wrap:anywhere]" dir="ltr">
                    {i.capabilities.join(', ')}
                  </span>
                  {i.problem ? <ProblemLine problem={i.problem} /> : null}
                </span>
                <span role="cell" className="justify-self-end md:justify-self-start">
                  <InstallStatus status={i.status} />
                </span>
                <span role="cell" className="col-start-2 col-end-4 md:col-auto">
                  <SourceLine item={i} />
                </span>
                <span role="cell" className="col-start-2 md:col-auto">
                  <AgentChips agents={i.agents} size={22} />
                </span>
                <span role="cell" className="col-start-3 row-start-3 justify-self-end md:col-auto md:row-auto">
                  <Button variant="ghost" size="icon" className="size-7" aria-expanded={isOpen} aria-label={isOpen ? t('Hide details') : t('Show details')} onClick={() => setOpen(isOpen ? null : i.id)}>
                    <ChevronDown size={16} className={cn('transition-transform', isOpen && 'rotate-180')} />
                  </Button>
                </span>
              </div>
              {isOpen ? (
                <div role="row" className="border-b border-line bg-subtle px-3 py-3">
                  <div role="cell">{details(i)}</div>
                </div>
              ) : null}
            </Fragment>
          );
        })}
      </div>
      </ScrollBox>
      <InstallSkillsPanel open={panel} org={org} project={project} state={install} initial={[...chosen].filter((id) => waitingItems.some((w) => w.id === id))} onClose={() => setPanel(false)} onFinished={finished} />
    </Card>
  );
}
