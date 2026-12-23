// Communications (mockups: Comms.dc.html for the swimlanes, CommsThread.dc.html for a thread). Serves
// /communications and /communications/:thread. How the agents talk to each other and to the human, from
// the real project event stores (GET /api/communications, /api/communications/threads/:id), live through
// the shared event stream. Filters live in the address (?org, project, feature, agent, range, mode, hide,
// lanes, m) so a thread link keeps them. With no range chosen it opens on the shortest range that has
// messages (1h, 24h, then All). The map sits on the left, the swimlanes take the rest at full height, and a
// selected message opens in a side drawer.
import { ScrollBox } from '../components/ui/scroll';
import { Radio, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { PageHeader, type Crumb } from '../components/PageHeader';
import { Button, ButtonLink } from '../components/ui/button';
import { FormMessage, Select } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { useEvents } from '../hooks/useEvents';
import { cn } from '../lib/cn';
import type { EventsStatus } from '../lib/events';
import { formatNumber, intlLocale, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { comms, type CommAgent, type CommKind, type CommMessage, type CommsResponse } from '../components/communications/api';
import { agentStates, chipOf, KIND_STYLE, lanesOf, rangeMs, RANGES, TYPE_CHIPS, type RangeKey } from '../components/communications/model';
import { CommsMap, MessageDetail, NeedsYou, Pulse, ThreadMessages } from '../components/communications/parts';
import { Swimlanes } from '../components/communications/Swimlanes';
import { rich } from '../lib/rich';
import { roleLabel } from '../lib/labels';
import { useNow } from '../hooks/useNow';
import { Segmented } from '../components/ui/segmented';

type Lanes = 'agents' | 'departments';

/** The live stream's state, in English (shown with t()). */
const STREAM_LABEL: Record<EventsStatus, string> = { idle: 'not connected', connecting: 'connecting', open: 'live', reconnecting: 'reconnecting' };

/** A compact select of the filter row; its label is for screen readers (the first option names it). */
function FilterSelect({ id, label, value, onChange, children }: { id: string; label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <div className="min-w-0 [flex:1_1_120px]">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-9 text-[13px]">
        {children}
      </Select>
    </div>
  );
}

function EmptyState({ data, onAll, range }: { data: CommsResponse; onAll: () => void; range: RangeKey }) {
  const { phone } = useAuth();
  if (!data.projects.length) {
    return (
      <section className="flex flex-col gap-3 rounded-card border border-dashed border-line-strong bg-subtle p-6">
        <p className="m-0 font-display text-xl leading-[26px]">{t('No agent messages yet')}</p>
        <p className="m-0 max-w-[64ch] text-muted">
          {t('Communications shows how your agents talk: handoffs, review comments, questions, blocks and the approvals they ask you for. It reads the event log of each project that is set up on this machine, and none is yet.')}
        </p>
        <p className="m-0 max-w-[64ch] text-sm text-ink-2">
          {rich(t('Add a project, run {command} in its folder, then ask Horus for a feature in Claude Code. Messages show here as they happen.'), { command: <code dir="ltr">deir init</code> })}
        </p>
        <div>
          {phone ? null : (
            <ButtonLink variant="primary" to={paths.addProject()}>
              {t('Add project')}
            </ButtonLink>
          )}
        </div>
      </section>
    );
  }
  const older = data.history.total && range !== 'all';
  return (
    <div className="flex flex-col items-center gap-3 rounded-card border border-dashed border-line-strong bg-subtle px-6 py-10 text-center">
      <p className="m-0 font-display text-xl leading-[26px]">{older ? t('Nothing in this time range') : t('No messages in this view yet')}</p>
      <p className="m-0 max-w-[56ch] text-[13px] text-muted">
        {older
          ? tp(data.history.total, '{n} older message in this view.', '{n} older messages in this view.')
          : t('No messages in this view yet. They appear as agents hand off work, comment on reviews, ask questions or wait for your approval; this page updates by itself.')}
      </p>
      {older ? (
        <Button variant="primary" onClick={onAll}>
          {t('Show all messages')}
        </Button>
      ) : null}
    </div>
  );
}

export default function Communications() {
  const { thread } = useParams();
  const [params, setParams] = useSearchParams();

  const org = params.get('org') ?? '';
  const project = params.get('project') ?? '';
  const feature = params.get('feature') ?? '';
  const agent = params.get('agent') ?? '';
  const chosen = RANGES.some((r) => r.value === params.get('range')) ? (params.get('range') as RangeKey) : null;
  const range = (chosen ?? '1h') as RangeKey;
  const live = params.get('mode') !== 'replay';
  const lanesBy: Lanes = params.get('lanes') === 'departments' ? 'departments' : 'agents';
  const hidden = useMemo(() => new Set((params.get('hide') ?? '').split(',').filter(Boolean) as CommKind[]), [params]);
  const selectedParam = params.get('m') ?? '';

  const set = useCallback(
    (change: Record<string, string | null>, replace = true) => {
      const next = new URLSearchParams(params);
      for (const [k, v] of Object.entries(change)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, v);
      }
      setParams(next, { replace });
    },
    [params, setParams],
  );

  // Reload on project events in view (debounced), and every minute in Live to slide the window.
  const [tick, setTick] = useState(0);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bump = useCallback(() => {
    if (pending.current) return;
    pending.current = setTimeout(() => {
      pending.current = null;
      setTick((t) => t + 1);
    }, 1000);
  }, []);
  useEffect(
    () => () => {
      if (pending.current) clearTimeout(pending.current);
    },
    [],
  );
  const { status } = useEvents(
    () => {
      if (live) bump();
    },
    (e) => (!org || (org === 'none' ? e.company === null : e.company === org)) && (!project || e.project === project) && e.type !== 'file.read',
  );
  const now = useNow(15_000, live);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setTick((x) => x + 1), 60_000);
    return () => clearInterval(t);
  }, [live]);

  const list = useApi(
    () =>
      comms.list({
        ...(org ? { org } : {}),
        ...(project ? { project } : {}),
        ...(feature ? { feature } : {}),
        ...(agent ? { agent } : {}),
        ...(range !== 'all' ? { since: new Date(Date.now() - rangeMs(range)).toISOString() } : {}),
      }),
    [org, project, feature, agent, range, tick],
  );
  const th = useApi(thread ? () => comms.thread(thread) : null, [thread, tick]);

  const data = list.data;
  // No range chosen and nothing in the last hour: open on the shortest range that has messages.
  useEffect(() => {
    if (chosen || !data || data.messages.length || !data.history.last) return;
    const age = Date.now() - Date.parse(data.history.last);
    set({ range: age < rangeMs('24h') ? '24h' : 'all' });
  }, [chosen, data, set]);
  const agents = useMemo(() => {
    const m = new Map<string, CommAgent>();
    for (const a of [...(data?.agents ?? []), ...(th.data?.agents ?? [])]) if (!m.has(a.key)) m.set(a.key, a);
    return m;
  }, [data, th.data]);
  const roster = useMemo(() => [...agents.values()].sort((a, b) => a.order - b.order), [agents]);

  const messages = useMemo(() => (data?.messages ?? []).filter((m) => !hidden.has(chipOf(m.kind))), [data, hidden]);
  const spans = data?.spans ?? [];
  const end = live ? now : Math.max(now, data ? Date.parse(data.now) : now);
  const start = range === 'all' ? Math.min(end - 3600_000, data?.history.first ? Date.parse(data.history.first) - 60_000 : end - 3600_000) : end - rangeMs(range);
  const lanes = useMemo(() => lanesOf(messages, spans, roster, lanesBy), [messages, spans, roster, lanesBy]);
  const states = useMemo(() => agentStates(spans), [spans]);
  const questions = useMemo(() => messages.filter((m) => m.needs_you && m.kind === 'question'), [messages]);
  const approvals = data?.approvals ?? [];
  const needsCount = approvals.length + questions.length;

  // Replay: a cursor in time; later messages fade.
  const [cursor, setCursor] = useState<number | null>(null);
  useEffect(() => {
    if (live) setCursor(null);
    else setCursor((c) => c ?? end);
    // a new mode only
  }, [live]);
  const playing = useRef<ReturnType<typeof setInterval> | null>(null);
  const play = () => {
    if (playing.current) clearInterval(playing.current);
    const from = cursor ?? start;
    const steps = 80;
    let i = 0;
    playing.current = setInterval(() => {
      i++;
      setCursor(from + ((end - from) * i) / steps);
      if (i >= steps && playing.current) {
        clearInterval(playing.current);
        playing.current = null;
      }
    }, 100);
  };
  useEffect(
    () => () => {
      if (playing.current) clearInterval(playing.current);
    },
    [],
  );

  const threadMsgs = useMemo(() => (th.data?.messages ?? []).filter((m) => !hidden.has(chipOf(m.kind))), [th.data, hidden]);
  const pool = thread ? threadMsgs : messages;
  // The drawer shows the message picked (?m); in a thread, its latest one is highlighted.
  const picked: CommMessage | undefined = pool.find((m) => m.id === selectedParam);
  const selected: CommMessage | undefined = picked ?? (thread ? pool[pool.length - 1] : undefined);
  useEffect(() => {
    if (!picked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') set({ m: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picked, set]);

  const search = (extra: Record<string, string | null> = {}) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(extra)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    const s = next.toString();
    return s ? `?${s}` : '';
  };
  const threadHref = (m: CommMessage) => `${paths.communications(m.thread)}${search({ m: m.id })}`;
  // A message opens in the drawer; the drawer links on to its thread.
  const openMessage = (m: CommMessage) => set({ m: m.id }, false);

  const projectsInOrg = (data?.projects ?? []).filter((p) => !org || (org === 'none' ? p.org === null : p.org === org));
  const proj = (data?.projects ?? []).find((p) => p.id === project && (!org || (org === 'none' ? p.org === null : p.org === org)));
  const featureTitle = (m: CommMessage) => (data?.projects ?? []).find((p) => p.id === m.project && p.org === m.org)?.features.find((f) => f.slug === m.feature)?.title ?? m.feature;

  const orgName = org && org !== 'none' ? (data?.organizations.find((o) => o.id === org)?.name ?? org) : null;
  const crumbs: Crumb[] = [{ label: t('Organizations'), to: paths.home() }];
  if (orgName && org !== 'none') crumbs.push({ label: orgName, to: paths.org(org) });
  if (proj) crumbs.push({ label: proj.name, to: paths.project(proj.org, proj.id) });
  crumbs.push({ label: t('Communications'), ...(thread ? { to: `${paths.communications()}${search({ m: null })}` } : {}) });
  if (thread && th.data) crumbs.push({ label: th.data.thread.title });

  const featureCount = feature ? 1 : (proj?.features.length ?? 0);
  const scopeNote = proj ? `${proj.name}${featureCount ? ` · ${tp(featureCount, '{n} feature', '{n} features')}` : ''}` : tp(projectsInOrg.length, '{n} project', '{n} projects');

  return (
    <div className="flex flex-col gap-6">
      <PageHeader crumbs={crumbs} title={t('Communications')} description={t('Who talks to whom, about what, and what waits on you.')} />

      <section aria-label={t('Filters')} className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface px-3.5 py-3 shadow-card">
        <FilterSelect id="f-org" label={t('Organization')} value={org} onChange={(v) => set({ org: v, project: null, feature: null, m: null })}>
          <option value="">{t('All organizations')}</option>
          {(data?.organizations ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
          {data?.has_standalone ? <option value="none">{t('No organization (standalone)')}</option> : null}
        </FilterSelect>
        <FilterSelect id="f-proj" label={t('Project')} value={project} onChange={(v) => set({ project: v, feature: null, m: null })}>
          <option value="">{t('All projects')}</option>
          {projectsInOrg.map((p) => (
            <option key={`${p.org ?? '-'}/${p.id}`} value={p.id}>
              {org ? p.name : `${p.name}${p.org_name ? ` (${p.org_name})` : ''}`}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect id="f-feat" label={t('Feature')} value={feature} onChange={(v) => set({ feature: v, m: null })}>
          <option value="">{proj ? t('All features') : t('Pick a project first')}</option>
          {(proj?.features ?? []).map((f) => (
            <option key={f.slug} value={f.slug}>
              {f.title}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect id="f-agents" label={t('Agents')} value={agent} onChange={(v) => set({ agent: v, m: null })}>
          <option value="">{t('All {n} agents', { n: formatNumber(roster.length) })}</option>
          {roster.map((a) => (
            <option key={a.key} value={a.key}>
              {t('{name} ({role})', { name: a.name, role: roleLabel(a.key) })}
            </option>
          ))}
        </FilterSelect>
        <Segmented label={t('Time range')} value={range} onChange={(v) => set({ range: v })} options={RANGES.map((r) => ({ value: r.value, label: t(r.label) }))} className="flex-none [&>button]:min-h-8 [&>button]:text-xs" />
        <Segmented
          label={t('Live or replay')}
          value={live ? 'live' : 'replay'}
          onChange={(v) => set({ mode: v === 'live' ? null : 'replay' })}
          options={[
            { value: 'live', label: t('Live') },
            { value: 'replay', label: t('Replay') },
          ]}
          className="flex-none [&>button]:min-h-8 [&>button]:text-xs"
        />
        <details className="relative flex-none [&[open]>summary]:border-lapis">
          <summary className="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 whitespace-nowrap rounded-full border border-line-strong px-3 text-xs font-semibold text-ink [&::-webkit-details-marker]:hidden">
            <span aria-hidden="true" className="flex -space-x-0.5">
              {TYPE_CHIPS.filter((c) => !hidden.has(c.key)).slice(0, 4).map((c) => (
                <span key={c.key} className="size-2 rounded-full ring-1 ring-surface" style={{ background: KIND_STYLE[c.key].stroke }} />
              ))}
            </span>
            {t('Types {on}/{all}', { on: formatNumber(TYPE_CHIPS.length - hidden.size), all: formatNumber(TYPE_CHIPS.length) })}
          </summary>
        <span role="group" aria-label={t('Types')} className="absolute end-0 top-10 z-30 flex w-[260px] flex-wrap gap-1.5 rounded-card border border-line bg-surface p-2.5 shadow-xl">
          {TYPE_CHIPS.map((c) => {
            const on = !hidden.has(c.key);
            const stroke = KIND_STYLE[c.key].stroke;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  const next = new Set(hidden);
                  if (on) next.add(c.key);
                  else next.delete(c.key);
                  set({ hide: [...next].join(',') || null });
                }}
                style={on ? { borderColor: stroke, background: `color-mix(in srgb, ${stroke} 12%, transparent)` } : undefined}
                className={cn(
                  'inline-flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold',
                  on ? 'text-ink' : 'border-dashed border-line-strong bg-transparent text-muted line-through',
                )}
              >
                <span aria-hidden="true" className="size-2 rounded-full" style={{ background: stroke }} />
                {t(c.label)}
              </button>
            );
          })}
        </span>
        </details>
        <Link
          to={paths.approvals()}
          className={cn(
            'ms-auto inline-flex h-8 items-center gap-2 whitespace-nowrap rounded-full px-3.5 text-[13px] font-bold no-underline',
            needsCount ? 'bg-gold text-on-gold hover:text-on-gold' : 'bg-band text-ink-2 hover:text-ink',
          )}
        >
          {t('Needs you ({count})', { count: formatNumber(needsCount) })}
        </Link>
      </section>

      {list.error ? <FormMessage kind="error">{list.error}</FormMessage> : null}
      {thread && th.error ? <FormMessage kind="error">{th.error}</FormMessage> : null}

      {data ? (
        <>
          <Pulse messages={messages} start={start} end={end} now={now} live={live} cursor={cursor} onCursor={setCursor} />
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(320px,360px)_minmax(0,1fr)]">
            <CommsMap
              messages={messages}
              agentKeys={lanesBy === 'agents' ? lanes.map((l) => l.key) : lanesOf(messages, spans, roster, 'agents').map((l) => l.key)}
              agents={agents}
              states={states}
              now={now}
              selectedAgent={agent}
              onAgent={(k) => set({ agent: agent === k ? null : k, m: null })}
              waiting={needsCount}
            />
            <section aria-label={t('Conversation')} className="box-border flex min-w-0 flex-col gap-3.5 rounded-card border border-line bg-surface px-4 pb-4 pt-1.5 shadow-card">
              <div role="tablist" aria-label={t('View')} className="flex flex-wrap items-center gap-5 border-b border-line">
                <Link
                  role="tab"
                  aria-selected={!thread}
                  to={`${paths.communications()}${search({ m: selected && !thread ? selected.id : null })}`}
                  className={cn('-mb-px flex min-h-10 items-center border-b-2 px-1 text-sm no-underline', !thread ? 'border-lapis font-semibold text-ink' : 'border-transparent font-medium text-muted')}
                >
                  {t('Swimlanes')}
                </Link>
                {thread || selected ? (
                  <Link
                    role="tab"
                    aria-selected={!!thread}
                    to={thread ? `${paths.communications(thread)}${search()}` : selected ? threadHref(selected) : '#'}
                    className={cn('-mb-px flex min-h-10 items-center border-b-2 px-1 text-sm no-underline', thread ? 'border-lapis font-semibold text-ink' : 'border-transparent font-medium text-muted')}
                  >
                    {t('Thread')}
                  </Link>
                ) : (
                  <span role="tab" aria-selected="false" aria-disabled="true" className="-mb-px flex min-h-10 items-center border-b-2 border-transparent px-1 text-sm font-medium text-muted">
                    {t('Thread')}
                  </span>
                )}
                <span className="ms-auto flex items-center gap-3 self-center">
                  {!thread ? (
                    <Segmented size="md"
                      label={t('Lanes')}
                      value={lanesBy}
                      onChange={(v) => set({ lanes: v === 'agents' ? null : v })}
                      options={[
                        { value: 'agents', label: t('Agents') },
                        { value: 'departments', label: t('Departments') },
                      ]}
                      className="[&>button]:min-h-7 [&>button]:text-xs"
                    />
                  ) : null}
                  <span className="text-xs text-muted">{scopeNote}</span>
                  <span className={cn('inline-flex items-center gap-1 text-xs', status === 'open' ? 'text-faience' : 'text-muted')} title={t('Live stream: {status}', { status: t(STREAM_LABEL[status]) })}>
                    <Radio aria-hidden="true" className="size-3.5" />
                    {t(STREAM_LABEL[status])}
                  </span>
                </span>
              </div>
              <NeedsYou approvals={approvals} questions={questions} agents={agents} now={now} onChanged={() => setTick((t) => t + 1)} threadLink={threadHref} />
              {thread ? (
                th.data ? (
                  <ThreadMessages
                    title={th.data.thread.title}
                    note={`${th.data.thread.project_name}${th.data.thread.org_name ? ` · ${th.data.thread.org_name}` : ''} · ${tp(threadMsgs.length, '{n} message', '{n} messages')}`}
                    messages={threadMsgs}
                    agents={agents}
                    selectedId={selected?.id}
                    onSelect={openMessage}
                    cursor={cursor}
                    onPlay={play}
                  />
                ) : th.loading ? (
                  <p className="m-0 text-[13px] text-muted">{t('Loading the thread…')}</p>
                ) : null
              ) : !messages.length ? (
                <EmptyState data={data} range={range} onAll={() => set({ range: 'all' })} />
              ) : lanes.length ? (
                <>
                  <ScrollBox size="tall" label={t('Swimlanes, scrolls')}>
                  <Swimlanes lanes={lanes} messages={messages} spans={spans} agents={agents} by={lanesBy} start={start} end={end} now={now} selectedId={selected?.id} cursor={cursor} onSelect={openMessage} />
                  </ScrollBox>
                  <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 border-t border-line pt-2.5 text-xs text-ink-2">
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className="box-border h-2.5 w-[18px] rounded-[3px] border border-faience bg-faience-bg" />
                      {t('Running')}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className="box-border h-2.5 w-[18px] rounded-[3px] border border-dashed border-gold-ink bg-band" />
                      {t('Waits on you')}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className="box-border h-2.5 w-[18px] rounded-[3px] border border-ochre bg-ochre-bg" />
                      {t('Blocked')}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className="size-3 bg-gold [clip-path:polygon(50%_0,100%_50%,50%_100%,0_50%)]" />
                      {t('Approval')}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden="true" className="box-border size-[11px] rounded-full border-[2.5px] border-gold" />
                      {t('Question to you')}
                    </span>
                    <span className="text-muted">{t('Arrows: colour and dash by type, as on the map. Select one to open its thread.')}</span>
                  </div>
                </>
              ) : (
                <p className="m-0 text-[13px] text-muted">{t('No agents talked in this view yet.')}</p>
              )}
              {data.more ? <p className="m-0 text-xs text-muted">{t('Showing the latest {n} messages of this range. Narrow the filters to see older ones.', { n: formatNumber(data.messages.length) })}</p> : null}
            </section>
          </div>
          {picked ? (
            <div className="fixed inset-0 z-40 flex justify-end bg-[rgb(15_17_21/0.18)]" onClick={() => set({ m: null })}>
              <div role="dialog" aria-modal="true" aria-label={t('Selected message')} className="flex h-full w-full max-w-[440px] flex-col gap-3 overflow-y-auto border-s border-line bg-surface p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
                <div className="flex justify-end">
                  <Button size="sm" variant="ghost" aria-label={t('Close')} onClick={() => set({ m: null })} autoFocus>
                    <X size={16} aria-hidden="true" />
                  </Button>
                </div>
                <MessageDetail message={picked} all={thread ? threadMsgs : messages} agents={agents} featureTitle={featureTitle} threadHref={threadHref(picked)} onThread={!!thread} plain />
              </div>
            </div>
          ) : null}
          {!live && thread ? null : !live ? (
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={play}>
                {cursor ? t('Play from {time}', { time: new Date(cursor).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', hour12: false }) }) : t('Play from the start')}
              </Button>
              <span className="text-xs text-muted">{t('Drag the replay slider under the pulse to move in time.')}</span>
            </div>
          ) : null}
        </>
      ) : list.loading ? (
        <p className="m-0 text-muted">{t('Loading messages…')}</p>
      ) : null}
    </div>
  );
}
