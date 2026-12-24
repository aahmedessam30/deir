// The Work list: every work item (features, fixes, docs changes, designs) carried to its end. What waits for
// the person comes first, then what is being built, then what is done. The kind, the organization, the project,
// the status and a search live in the address, so a filtered list can be shared. Where kinds mix, each row
// says its kind. The Work page shows it for every organization; an organization's Work tab shows it with the
// organization fixed. Long lists render 50 rows at a time.
import { ListChecks, Search, SlidersHorizontal } from 'lucide-react';
import { createContext, useContext, useDeferredValue, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { featuresApi, type FeatureListRow } from './api';
import { asKind, isKind, KINDS, KindTag, kindLabel, kindPlural, type Kind } from './kinds';
import { AgentMark, CriteriaPips, featurePath, groupOf, Origin, StateBadge, stepLabel, stepOf, waitsFor, WhereName, whereOf, type Group } from './parts';
import { Badge } from '../ui/badge';
import { Button, ButtonLink } from '../ui/button';
import { Card, CardHeader } from '../ui/card';
import { CopyLine } from '../ui/copy-line';
import { Input, Select } from '../ui/input';
import { ScrollBox, ShowMore, useStepped } from '../ui/scroll';
import { ColLabel, EmptyState, ErrorState, LoadingState, usd, useLiveReload } from '../work/ui';
import { useApi } from '../../hooks/useApi';
import { cn } from '../../lib/cn';
import { relativeTime } from '../../lib/format';
import { formatNumber, t, tp } from '../../lib/i18n';

type Show = 'all' | Group;

/** How a row names where it is: on an organization's tab every row is in that organization, so the project alone. */
const InOrg = createContext(false);

const projectKey = (org: string | null, project: string) => `${org ?? '-'}/${project}`;

/** The list, filtered from the address. `fixedOrg`: an organization's Work tab, where the organization is not a choice. */
export function WorkList({ fixedOrg }: { fixedOrg?: string }) {
  const list = useApi(() => featuresApi.list(), []);
  useLiveReload(list.reload);
  const [params, setParams] = useSearchParams();
  const org = fixedOrg ?? params.get('org') ?? '';
  const project = params.get('project') ?? '';
  const rawKind = params.get('kind');
  const kind: Kind | null = isKind(rawKind) ? rawKind : null;
  const raw = params.get('show');
  const show: Show = raw === 'you' || raw === 'building' || raw === 'done' ? raw : 'all';
  const [q, setQ] = useState(params.get('q') ?? '');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const words = useDeferredValue(q).trim().toLowerCase();
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const all = list.data?.features;
  // Everything but the kind: the kind choice counts what each kind has here.
  const placed = useMemo(
    () =>
      (all ?? []).filter(
        (f) =>
          (!org || (f.org ?? '-') === org) &&
          (!project || projectKey(f.org, f.project) === project) &&
          (!words || [f.title, f.slug, f.project, f.org_name ?? ''].some((x) => x.toLowerCase().includes(words))),
      ),
    [all, org, project, words],
  );
  const perKind = useMemo(() => {
    const n: Record<Kind, number> = { feature: 0, fix: 0, docs: 0, design: 0 };
    for (const f of placed) n[asKind(f.kind)]++;
    return n;
  }, [placed]);
  const inScope = useMemo(() => (kind ? placed.filter((f) => asKind(f.kind) === kind) : placed), [placed, kind]);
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

  if (list.error && !list.data) return <ErrorState message={list.error} onRetry={list.reload} />;
  if (!list.data) return <LoadingState label={t('Loading the work')} />;

  const anyHere = fixedOrg ? list.data.features.some((f) => f.org === fixedOrg) : list.data.features.length > 0;
  if (!anyHere) {
    return (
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
    );
  }

  const counts: Record<Show, number> = { all: inScope.length, you: groups.you.length, building: groups.building.length, done: groups.done.length };
  const SHOWS: { value: Show; label: string }[] = [
    { value: 'all', label: t('All') },
    { value: 'you', label: t('Waiting for you') },
    { value: 'building', label: t('Being built') },
    { value: 'done', label: t('Done') },
  ];
  const chosen = [kind, fixedOrg ? '' : org, project].filter(Boolean).length;
  const mixed = kind === null;
  const resetKey = `${org}|${project}|${words}|${kind ?? ''}`;

  return (
    <InOrg.Provider value={!!fixedOrg}>
      <div className="flex flex-col gap-2.5">
        <div role="group" aria-label={t('Filter the work')} className="-mx-4 flex min-w-0 gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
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
        {/* The search takes the room the choices leave; on a phone the choices fold behind "Filters". Space above it
            sets the status buttons apart as the page's tabs, the search as part of the list below. */}
        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-0 flex-[1000_1_180px]">
            <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                set({ q: e.target.value.trim() });
              }}
              aria-label={t('Find work')}
              placeholder={t('Find work')}
              className="h-9 ps-9 text-[13px]"
            />
          </div>
          <Button size="sm" aria-expanded={filtersOpen} aria-controls="work-filters" onClick={() => setFiltersOpen((v) => !v)} className="h-9 flex-none sm:hidden">
            <SlidersHorizontal size={15} aria-hidden="true" />
            {t('Filters')}
            {chosen ? <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-ink px-1.5 text-xs text-bg">{formatNumber(chosen)}</span> : null}
          </Button>
          <div id="work-filters" className={cn('w-full flex-col gap-2.5 sm:flex sm:w-auto sm:flex-[1_1_480px] sm:flex-row', filtersOpen ? 'flex' : 'hidden')}>
            <Select aria-label={t('Kind')} value={kind ?? ''} onChange={(e) => set({ kind: e.target.value })} className="h-9 min-w-0 text-[13px] sm:flex-1">
              <option value="">{t('All kinds')}</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {kindPlural(k)} ({formatNumber(perKind[k])})
                </option>
              ))}
            </Select>
            {fixedOrg ? null : (
              <Select aria-label={t('Organization')} value={org} onChange={(e) => set({ org: e.target.value, project: '' })} className="h-9 min-w-0 text-[13px] sm:flex-[1.4]">
                <option value="">{t('All organizations')}</option>
                {orgs.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            )}
            <Select aria-label={t('Project')} value={project} onChange={(e) => set({ project: e.target.value })} className="h-9 min-w-0 text-[13px] sm:flex-1">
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
      </div>

      {!inScope.length ? (
        <Card>
          <EmptyState
            icon={<Search size={28} />}
            title={t('Nothing matches')}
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
      {groups.you.length && (show === 'all' || show === 'you') ? <WaitingForYou list={groups.you} mixed={mixed} /> : null}
      {groups.building.length && (show === 'all' || show === 'building') ? <Building list={groups.building} kind={kind} resetKey={resetKey} /> : null}
      {groups.done.length && (show === 'all' || show === 'done') ? <Done list={groups.done} kind={kind} open={show === 'done'} resetKey={resetKey} /> : null}
    </InOrg.Provider>
  );
}

/** The grey line under a title: the kind first where kinds mix, then where the item is. */
function Where({ f, mixed }: { f: FeatureListRow; mixed: boolean }) {
  const inOrg = useContext(InOrg);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
      {mixed ? (
        <>
          <KindTag kind={f.kind} />
          <span aria-hidden="true">·</span>
        </>
      ) : null}
      <WhereName f={inOrg ? { ...f, org_name: null } : f} />
      {!mixed && f.origin === 'claude_code' ? (
        <span className="hidden items-center gap-1.5 sm:inline-flex">
          <span aria-hidden="true">·</span>
          <Origin origin={f.origin} short />
        </span>
      ) : null}
    </span>
  );
}

function WaitingForYou({ list, mixed }: { list: FeatureListRow[]; mixed: boolean }) {
  return (
    <Card>
      <CardHeader title={t('Waiting for you')} note={tp(list.length, '{n} item', '{n} items')} />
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
                  <Where f={f} mixed={mixed} />
                </span>
                <span className={cn('min-w-0 flex-[1_1_220px] text-[13px]', f.stopped ? 'text-ochre' : 'text-ink-2')}>
                  {waitsFor(f)} <span className="whitespace-nowrap text-muted">· {relativeTime(since)}</span>
                </span>
                <ButtonLink size="sm" variant={draft ? 'primary' : 'secondary'} to={featurePath(f)} className="sm:w-[132px]">
                  {draft ? (f.lane === 'fix' ? t('Read the plan') : t('Read the draft')) : f.stopped ? t('See why') : t('See the design')}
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

function Building({ list, kind, resetKey }: { list: FeatureListRow[]; kind: Kind | null; resetKey: string }) {
  const step = useStepped(list, 50, resetKey);
  return (
    <Card>
      <CardHeader title={t('Being built')} note={tp(new Set(list.map((f) => `${f.org}/${f.project}`)).size, 'In {n} project', 'In {n} projects')} />
      <div className={cn('hidden', COLS)}>
        <ColLabel>{kind ? kindLabel(kind) : t('Item')}</ColLabel>
        <ColLabel>{t('Stage')}</ColLabel>
        <ColLabel>{t('Working now')}</ColLabel>
        <ColLabel>{t('Criteria')}</ColLabel>
        <ColLabel>{t('Waits for')}</ColLabel>
        <ColLabel className="text-end">{t('Cost')}</ColLabel>
      </div>
      <ScrollBox size="feed" label={t('Being built, scrolls')} bleed className="-mt-1.5">
        <ul className="m-0 list-none p-0">
          {step.shown.map((f) => (
            <Row key={`${f.org}/${f.project}/${f.slug}`} f={f} mixed={!kind} />
          ))}
          <ShowMore as="li" rest={step.rest} more={step.more} />
        </ul>
      </ScrollBox>
    </Card>
  );
}

function Row({ f, mixed }: { f: FeatureListRow; mixed: boolean }) {
  const offline = !!f.laptop && !f.laptop.online;
  const who = offline ? undefined : f.working[0];
  const step = stepOf(f);
  return (
    <li className={cn('flex flex-col gap-2 border-t border-line py-3 lg:items-center', COLS)}>
      <span className="flex min-w-0 flex-col gap-0.5">
        <Link to={featurePath(f)} className="font-semibold text-ink no-underline hover:text-lapis lg:truncate">
          {f.title}
        </Link>
        <Where f={f} mixed={mixed} />
      </span>
      <span className="flex items-center gap-2 lg:contents">
        <span className="flex flex-wrap items-center gap-x-2 text-[13px]">
          {offline ? <Badge>{t('Paused')}</Badge> : stepLabel(step, f)}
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

function Done({ list, kind, open, resetKey }: { list: FeatureListRow[]; kind: Kind | null; open: boolean; resetKey: string }) {
  const inOrg = useContext(InOrg);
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
                  <th scope="col">{kind ? kindLabel(kind) : t('Item')}</th>
                  {kind ? null : <th scope="col">{t('Kind')}</th>}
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
                    {kind ? null : (
                      <td>
                        <KindTag kind={f.kind} />
                      </td>
                    )}
                    <td className="text-[13px] text-muted">
                      <bdi>{whereOf(inOrg ? { ...f, org_name: null } : f)}</bdi>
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
