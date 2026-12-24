// Features: every work item across organizations and projects, carried to its end. What waits for the person
// comes first, then what is being built, then what is done. Filters by organization and project and a search
// live in the address, so a filtered list can be shared. Long lists render 50 rows at a time.
import { ListChecks, Search } from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { featuresApi, type FeatureListRow } from '../components/features/api';
import { AgentMark, CriteriaPips, featurePath, groupOf, Origin, StateBadge, stepLabel, stepOf, waitsFor, whereOf, type Group } from '../components/features/parts';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { CopyLine } from '../components/ui/copy-line';
import { Input, Select } from '../components/ui/input';
import { ScrollBox, ShowMore, useStepped } from '../components/ui/scroll';
import { ColLabel, EmptyState, ErrorState, LoadingState, usd, useLiveReload } from '../components/work/ui';
import { useApi } from '../hooks/useApi';
import { cn } from '../lib/cn';
import { relativeTime } from '../lib/format';
import { formatNumber, t, tp } from '../lib/i18n';

type Show = 'all' | Group;

const projectKey = (org: string | null, project: string) => `${org ?? '-'}/${project}`;

export default function Features() {
  const list = useApi(() => featuresApi.list(), []);
  useLiveReload(list.reload);
  const [params, setParams] = useSearchParams();
  const org = params.get('org') ?? '';
  const project = params.get('project') ?? '';
  const raw = params.get('show');
  const show: Show = raw === 'you' || raw === 'building' || raw === 'done' ? raw : 'all';
  const [q, setQ] = useState(params.get('q') ?? '');
  const words = useDeferredValue(q).trim().toLowerCase();
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const all = list.data?.features;
  const inScope = useMemo(
    () =>
      (all ?? []).filter(
        (f) =>
          (!org || (f.org ?? '-') === org) &&
          (!project || projectKey(f.org, f.project) === project) &&
          (!words || [f.title, f.slug, f.project, f.org_name ?? ''].some((x) => x.toLowerCase().includes(words))),
      ),
    [all, org, project, words],
  );
  const groups = useMemo(() => {
    const out: Record<Group, FeatureListRow[]> = { you: [], building: [], done: [] };
    for (const f of inScope) out[groupOf(f)].push(f);
    out.done.sort((a, b) => (b.done_at ?? b.updated_at).localeCompare(a.done_at ?? a.updated_at));
    return out;
  }, [inScope]);

  const orgs = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of list.data?.projects ?? []) m.set(p.org ?? '-', p.org_name ?? t('Standalone'));
    return [...m];
  }, [list.data]);
  const projects = (list.data?.projects ?? []).filter((p) => !org || (p.org ?? '-') === org);

  const header = (
    <PageHeader crumbs={[{ label: t('Workspace') }, { label: t('Features') }]} title={t('Features')} description={t('Work carried to the end: each feature runs until all its criteria pass.')} />
  );
  if (list.error && !list.data) return (<>{header}<ErrorState message={list.error} onRetry={list.reload} /></>);
  if (!list.data) return (<>{header}<LoadingState label={t('Loading features')} /></>);

  if (!list.data.features.length) {
    return (
      <>
        {header}
        <Card>
          <EmptyState icon={<ListChecks size={30} className="text-gold-ink" />} title={t('Your first feature starts in Claude Code')}>
            <span className="flex flex-col items-center gap-3">
              <span>{t('Ask Horus for what you want in a Claude Code session in your project. He writes the criteria and the plan; you approve them here, and the agents work until every criterion passes.')}</span>
              <span className="w-full max-w-md">
                <CopyLine text='deir feature new "Booking reminders by text message"' />
              </span>
            </span>
          </EmptyState>
        </Card>
      </>
    );
  }

  const counts: Record<Show, number> = { all: inScope.length, you: groups.you.length, building: groups.building.length, done: groups.done.length };
  const SHOWS: { value: Show; label: string }[] = [
    { value: 'all', label: t('All') },
    { value: 'you', label: t('Waiting for you') },
    { value: 'building', label: t('Being built') },
    { value: 'done', label: t('Done') },
  ];

  return (
    <>
      {header}
      <div className="flex flex-wrap items-center gap-2.5">
        <div role="group" aria-label={t('Filter features')} className="-mx-4 flex min-w-0 gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
          {SHOWS.map((s) => {
            const on = show === s.value;
            const n = counts[s.value];
            return (
              <button
                key={s.value}
                type="button"
                aria-pressed={on}
                onClick={() => set({ show: s.value === 'all' ? '' : s.value })}
                className={cn(
                  'inline-flex min-h-9 flex-none cursor-pointer items-center gap-2 rounded-full border px-3.5 text-[13px] font-semibold',
                  on ? 'border-ink bg-ink text-bg' : 'border-line-strong bg-surface text-ink-2 hover:bg-band',
                )}
              >
                {s.label}
                <span className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs', s.value === 'you' && n ? 'bg-gold text-on-gold' : on ? 'bg-bg/20' : 'bg-band text-muted')}>{formatNumber(n)}</span>
              </button>
            );
          })}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2.5 xl:ms-auto xl:w-auto">
          <div className="relative min-w-0 flex-[1_1_200px] xl:w-60">
            <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                set({ q: e.target.value.trim() });
              }}
              aria-label={t('Find a feature')}
              placeholder={t('Find a feature')}
              className="h-9 ps-9 text-[13px]"
            />
          </div>
          <Select aria-label={t('Organization')} value={org} onChange={(e) => set({ org: e.target.value, project: '' })} className="h-9 min-w-0 flex-[1_1_140px] text-[13px] xl:w-44">
            <option value="">{t('All organizations')}</option>
            {orgs.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <Select aria-label={t('Project')} value={project} onChange={(e) => set({ project: e.target.value })} className="h-9 min-w-0 flex-[1_1_140px] text-[13px] xl:w-44">
            <option value="">{t('All projects')}</option>
            {orgs
              .filter(([id]) => !org || id === org)
              .map(([id, name]) => (
                <optgroup key={id} label={name}>
                  {projects
                    .filter((p) => (p.org ?? '-') === id)
                    .map((p) => (
                      <option key={p.id} value={projectKey(p.org, p.id)}>
                        {p.id}
                      </option>
                    ))}
                </optgroup>
              ))}
          </Select>
        </div>
      </div>

      {!inScope.length ? (
        <Card>
          <EmptyState
            icon={<Search size={28} />}
            title={t('No feature matches')}
            action={
              <Button
                size="sm"
                onClick={() => {
                  setQ('');
                  setParams({}, { replace: true });
                }}
              >
                {t('Clear the filters')}
              </Button>
            }
          />
        </Card>
      ) : null}
      {groups.you.length && (show === 'all' || show === 'you') ? <WaitingForYou list={groups.you} /> : null}
      {groups.building.length && (show === 'all' || show === 'building') ? <Building list={groups.building} resetKey={`${org}|${project}|${words}`} /> : null}
      {groups.done.length && (show === 'all' || show === 'done') ? <Done list={groups.done} open={show === 'done'} resetKey={`${org}|${project}|${words}`} /> : null}
    </>
  );
}

function Where({ f }: { f: FeatureListRow }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
      <bdi className="truncate">{whereOf(f)}</bdi>
      {f.origin === 'claude_code' ? (
        <>
          <span aria-hidden="true">·</span>
          <Origin origin={f.origin} short />
        </>
      ) : null}
    </span>
  );
}

function WaitingForYou({ list }: { list: FeatureListRow[] }) {
  return (
    <Card>
      <CardHeader title={t('Waiting for you')} note={tp(list.length, '{n} feature', '{n} features')} />
      <ScrollBox size="feed" label={t('Waiting for you, scrolls')} bleed>
        <ul className="m-0 list-none p-0">
          {list.map((f) => {
            const draft = !f.stopped && f.waiting.some((w) => w.kind === 'G1' || w.kind === 'G2');
            const since = f.waiting[0]?.requested_at ?? f.updated_at;
            return (
              <li key={`${f.org}/${f.project}/${f.slug}`} className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line py-3">
                <span className="w-[124px] flex-none">
                  <StateBadge f={f} />
                </span>
                <span className="flex min-w-0 flex-[1_1_260px] flex-col gap-0.5">
                  <Link to={featurePath(f)} className="font-semibold text-ink no-underline hover:text-lapis">
                    {f.title}
                  </Link>
                  <Where f={f} />
                </span>
                <span className={cn('min-w-0 flex-[1_1_220px] text-[13px]', f.stopped ? 'text-ochre' : 'text-ink-2')}>
                  {waitsFor(f)} <span className="whitespace-nowrap text-muted">· {relativeTime(since)}</span>
                </span>
                <ButtonLink size="sm" variant={draft ? 'primary' : 'secondary'} to={featurePath(f)} className="sm:w-[132px]">
                  {draft ? t('Read the draft') : f.stopped ? t('See why') : t('See the design')}
                </ButtonLink>
              </li>
            );
          })}
        </ul>
      </ScrollBox>
    </Card>
  );
}

const COLS = 'lg:grid lg:grid-cols-[minmax(0,2.3fr)_minmax(0,1fr)_minmax(0,1.25fr)_104px_minmax(0,1.6fr)_64px] lg:gap-4';

function Building({ list, resetKey }: { list: FeatureListRow[]; resetKey: string }) {
  const step = useStepped(list, 50, resetKey);
  return (
    <Card>
      <CardHeader title={t('Being built')} note={tp(new Set(list.map((f) => `${f.org}/${f.project}`)).size, 'In {n} project', 'In {n} projects')} />
      <div className={cn('hidden', COLS)}>
        <ColLabel>{t('Feature')}</ColLabel>
        <ColLabel>{t('Stage')}</ColLabel>
        <ColLabel>{t('Working now')}</ColLabel>
        <ColLabel>{t('Criteria')}</ColLabel>
        <ColLabel>{t('Waits for')}</ColLabel>
        <ColLabel className="text-end">{t('Cost')}</ColLabel>
      </div>
      <ScrollBox size="feed" label={t('Being built, scrolls')} bleed className="-mt-1.5">
        <ul className="m-0 list-none p-0">
          {step.shown.map((f) => (
            <Row key={`${f.org}/${f.project}/${f.slug}`} f={f} />
          ))}
          <ShowMore as="li" rest={step.rest} more={step.more} />
        </ul>
      </ScrollBox>
    </Card>
  );
}

function Row({ f }: { f: FeatureListRow }) {
  const offline = !!f.laptop && !f.laptop.online;
  const who = offline ? undefined : f.working[0];
  const step = stepOf(f);
  return (
    <li className={cn('flex flex-col gap-2 border-t border-line py-3 lg:items-center', COLS)}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <Link to={featurePath(f)} className="font-semibold text-ink no-underline hover:text-lapis lg:truncate">
          {f.title}
        </Link>
        <Where f={f} />
      </span>
      <span className="flex items-center gap-2 lg:contents">
        <span className="flex flex-wrap items-center gap-x-2 text-[13px]">
          {offline ? <Badge>{t('Paused')}</Badge> : stepLabel(step)}
          {f.round > 1 ? <span className="text-muted">{t('round {n}', { n: formatNumber(f.round) })}</span> : null}
        </span>
        <span aria-hidden="true" className="text-faint lg:hidden">
          ·
        </span>
        <span className="flex min-w-0 items-center gap-2 text-[13px]">
          {who ? (
            <>
              <span className="hidden lg:flex">
                <AgentMark role={who.role} size={24} />
              </span>
              <span className="truncate">{who.name}</span>
              <span aria-hidden="true" className="live-dot size-[7px] flex-none rounded-full bg-faience" />
            </>
          ) : (
            <span className="text-muted">{t('Nobody')}</span>
          )}
        </span>
        <span className="ms-auto text-[13px] text-muted lg:hidden">{usd(f.spent_usd)}</span>
      </span>
      <CriteriaPips c={f.criteria} />
      <span className="min-w-0 text-[13px] text-ink-2">{waitsFor(f, step)}</span>
      <span className="hidden text-end text-[13px] text-muted lg:block">{usd(f.spent_usd)}</span>
    </li>
  );
}

function Done({ list, open, resetKey }: { list: FeatureListRow[]; open: boolean; resetKey: string }) {
  const [shown, setShown] = useState(false);
  const on = shown || open;
  const step = useStepped(list, 50, resetKey);
  return (
    <section className="flex flex-col gap-3">
      <button type="button" aria-expanded={on} onClick={() => setShown((v) => !v)} className="cursor-pointer self-start border-0 bg-transparent p-0 font-display text-xl text-ink">
        {t('Done')}{' '}
        <span className="font-sans text-[13px] text-muted">
          ({formatNumber(list.length)}) {on ? t('Hide') : t('Show')}
        </span>
      </button>
      {on ? (
        <Card className="p-0">
          <ScrollBox size="feed" table label={t('Done, scrolls')}>
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">{t('Feature')}</th>
                  <th scope="col">{t('Where')}</th>
                  <th scope="col">{t('Criteria')}</th>
                  <th scope="col">{t('Finished')}</th>
                  <th scope="col">{t('Cost')}</th>
                </tr>
              </thead>
              <tbody>
                {step.shown.map((f) => (
                  <tr key={`${f.org}/${f.project}/${f.slug}`}>
                    <th scope="row">
                      <Link to={featurePath(f)} className="font-semibold text-ink no-underline hover:text-lapis">
                        {f.title}
                      </Link>
                    </th>
                    <td className="text-[13px] text-muted">
                      <bdi>{whereOf(f)}</bdi>
                    </td>
                    <td className="whitespace-nowrap text-[13px]">{f.criteria.total ? t('{n} of {total}', { n: formatNumber(f.criteria.passed), total: formatNumber(f.criteria.total) }) : '—'}</td>
                    <td className="whitespace-nowrap text-[13px] text-muted">{relativeTime(f.done_at ?? f.updated_at)}</td>
                    <td className="text-[13px] text-muted">{usd(f.spent_usd)}</td>
                  </tr>
                ))}
                <ShowMore as="tr" rest={step.rest} more={step.more} />
              </tbody>
            </table>
          </ScrollBox>
        </Card>
      ) : null}
    </section>
  );
}
