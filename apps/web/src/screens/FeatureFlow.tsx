// One work item's flow (mockup: FeatureFlow.dc.html): the graph of agents, files and gates of its lane
// (planned edges from the lane, observed ones from the hooks' events), an inspector for the selected
// node, what the item cost, the gates that wait on you (approve here), and the item's events. Refreshes live.
import { ScrollBox } from '../components/ui/scroll';
import { useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { ActivityList } from '../components/work/ActivityList';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { FeatureCost } from '../components/work/FeatureCost';
import { workApi, type FeatureGraph, type GraphNode, type ProjectOverview } from '../components/work/api';
import { approvalKindLabel, EmptyState, ErrorState, laneLabel, LoadingState, stageLabel, usd, useLiveReload } from '../components/work/ui';
import { PageHeader, type Crumb } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Card, CardHeader } from '../components/ui/card';
import { useApi } from '../hooks/useApi';
import { cn } from '../lib/cn';
import { relativeTime } from '../lib/format';
import { t } from '../lib/i18n';
import { modelLabel, toolName } from '../lib/labels';
import { paths } from '../lib/paths';
import { rich } from '../lib/rich';

const PROGRESS_LABELS: Record<string, string> = { ready: 'Ready', working: 'Working', blocked: 'Blocked', done: 'Done', failed: 'Failed', stopped: 'Stopped', waiting: 'Waiting' };

/** Where a decision was made: "in chat", "on the dashboard" or "in a terminal". */
function sourceLabel(source: string | null | undefined): string {
  if (!source) return '';
  return source === 'chat' ? t('in chat') : source === 'dashboard' ? t('on the dashboard') : source === 'server' ? t('on the server') : t('in a terminal');
}

/** "Approved 2 hours ago in chat: “note”". */
function decidedLine(a: { status: string; decided_at?: string | null; source?: string | null; note?: string | null }): string {
  const time = a.decided_at ? relativeTime(a.decided_at) : '';
  const where = sourceLabel(a.source);
  if (a.status === 'withdrawn') return t('Withdrawn {time}: the item started again', { time }).trim();
  return `${t(a.status === 'approved' ? 'Approved {time}' : 'Sent back {time}', { time }).trim()}${where ? ` ${where}` : ''}${a.note ? `: “${a.note}”` : ''}`;
}

type Tone = 'done' | 'running' | 'waiting' | 'blocked' | 'gate' | 'missing';

function toneOf(n: GraphNode): Tone {
  const s = n.status;
  if (n.type === 'gate') return s === 'approved' || s === 'pass' ? 'done' : s === 'pending' ? 'gate' : s === 'rejected' || s === 'fail' ? 'blocked' : 'waiting';
  if (n.type === 'human') return s === 'ready' ? 'gate' : 'waiting';
  if (n.type === 'file') return s === 'written' ? 'done' : 'missing';
  if (s === 'done') return 'done';
  if (s === 'ready' || s === 'working' || s === 'active') return 'running';
  if (s === 'blocked' || s === 'failed' || s === 'stopped') return 'blocked';
  return 'waiting';
}

const TONE_CLASS: Record<Tone, { box: string; text: string; label: string }> = {
  done: { box: 'fill-malachite-bg stroke-malachite', text: 'fill-malachite', label: 'Done' },
  running: { box: 'fill-faience-bg stroke-faience', text: 'fill-faience', label: 'Running' },
  waiting: { box: 'fill-surface stroke-line-strong', text: 'fill-muted', label: 'Waiting' },
  blocked: { box: 'fill-ochre-bg stroke-ochre', text: 'fill-ochre', label: 'Blocked' },
  gate: { box: 'fill-gold-bg stroke-gold-ink', text: 'fill-gold-ink', label: 'Waits on you' },
  missing: { box: 'fill-surface stroke-line-strong', text: 'fill-faint', label: 'Not written yet' },
};

const COL_W = 168;
const NODE_W = 140;
const NODE_H = 46;
const FILE_H = 28;
const ROW_GAP = 16;
const PAD = 16;

interface Placed {
  node: GraphNode;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Columns by lane step (agents of a step stacked), its gate in the next column, files underneath. */
function layout(g: FeatureGraph): { placed: Map<string, Placed>; width: number; height: number } {
  const placed = new Map<string, Placed>();
  const columns: GraphNode[][] = [];
  let lastStep: string | undefined;
  for (const n of g.nodes) {
    if (n.type === 'file') continue;
    if (n.type === 'gate' && !n.id.startsWith('gate:dod')) {
      columns.push([n]);
      lastStep = undefined;
      continue;
    }
    if (n.step && n.step === lastStep && columns.length) columns[columns.length - 1]?.push(n);
    else columns.push([n]);
    lastStep = n.step;
  }
  let mainH = 0;
  columns.forEach((col, ci) => {
    col.forEach((n, ri) => {
      const isGate = n.type === 'gate';
      const w = isGate ? 64 : NODE_W;
      const h = isGate ? 40 : NODE_H;
      const x = PAD + ci * COL_W + (NODE_W - w) / 2;
      const y = PAD + ri * (NODE_H + ROW_GAP) + (NODE_H - h) / 2;
      placed.set(n.id, { node: n, x, y, w, h });
      mainH = Math.max(mainH, y + h);
    });
  });
  // Files: under the column of the first agent that writes (or, failing that, reads) them.
  const fileTop = mainH + 46;
  const perColumn = new Map<number, number>();
  let height = mainH + PAD;
  for (const n of g.nodes.filter((x) => x.type === 'file')) {
    const writer = g.edges.find((e) => e.kind === 'writes' && e.to === n.id && placed.has(e.from));
    const reader = g.edges.find((e) => e.kind === 'reads' && e.from === n.id && placed.has(e.to));
    const anchor = placed.get(writer?.from ?? reader?.to ?? '');
    const ci = anchor ? Math.round((anchor.x - PAD) / COL_W) : 0;
    const k = perColumn.get(ci) ?? 0;
    perColumn.set(ci, k + 1);
    const y = fileTop + k * (FILE_H + 10);
    placed.set(n.id, { node: n, x: PAD + ci * COL_W, y, w: NODE_W, h: FILE_H });
    height = Math.max(height, y + FILE_H + PAD);
  }
  return { placed, width: PAD * 2 + Math.max(1, columns.length) * COL_W - (COL_W - NODE_W), height };
}

function short(label: string): { name: string; sub: string } {
  const m = label.match(/^(.*?) \((.*)\)$/);
  return m ? { name: m[1] ?? label, sub: (m[2] ?? '').replace(/-/g, ' ') } : { name: label, sub: '' };
}

function Graph({ graph, selected, onSelect }: { graph: FeatureGraph; selected: string | null; onSelect: (id: string) => void }) {
  const { placed, width, height } = useMemo(() => layout(graph), [graph]);
  const edgePath = (from: Placed, to: Placed): string => {
    const fx = from.x + from.w / 2;
    const fy = from.y + from.h / 2;
    const tx = to.x + to.w / 2;
    const ty = to.y + to.h / 2;
    if (Math.abs(fy - ty) < 4) return `M ${from.x + from.w} ${fy} L ${to.x} ${ty}`;
    const sy = fy < ty ? from.y + from.h : from.y;
    const ey = fy < ty ? to.y : to.y + to.h;
    const my = (sy + ey) / 2;
    return `M ${fx} ${sy} C ${fx} ${my}, ${tx} ${my}, ${tx} ${ey}`;
  };
  return (
    <div data-scrollbox="" dir="ltr" role="region" tabIndex={0} aria-label={t('Flow graph, scrolls')} className="relative -mx-5 max-h-[min(640px,75vh)] overflow-auto overscroll-contain px-5">
      <svg role="group" aria-label={t('Flow graph')} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block">
        <defs>
          <marker id="ff-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-faint" />
          </marker>
          <marker id="ff-arrow-gold" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="fill-gold-ink" />
          </marker>
        </defs>
        {graph.edges.map((e, i) => {
          const from = placed.get(e.from);
          const to = placed.get(e.to);
          if (!from || !to) return null;
          const lit = selected !== null && (e.from === selected || e.to === selected);
          return (
            <path
              key={`${e.from}-${e.to}-${e.kind}-${i}`}
              d={edgePath(from, to)}
              fill="none"
              markerEnd={e.kind === 'gate' ? 'url(#ff-arrow-gold)' : 'url(#ff-arrow)'}
              strokeDasharray={e.kind === 'reads' ? '4 4' : e.kind === 'handoff' ? '2 3' : undefined}
              className={cn(e.kind === 'gate' ? 'stroke-gold-ink' : lit ? 'stroke-ink-2' : 'stroke-line-strong', e.observed ? 'opacity-100' : 'opacity-80')}
              strokeWidth={lit || e.observed ? 1.8 : 1.2}
            />
          );
        })}
        {[...placed.values()].map(({ node: n, x, y, w, h }) => {
          const tone = TONE_CLASS[toneOf(n)];
          const isSel = selected === n.id;
          const { name, sub } = short(n.label);
          return (
            <g
              key={n.id}
              role="button"
              tabIndex={0}
              aria-pressed={isSel}
              aria-label={`${n.label}, ${t(tone.label)}`}
              onClick={() => onSelect(n.id)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  onSelect(n.id);
                }
              }}
              className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-lapis"
            >
              {n.type === 'gate' ? (
                <rect x={x} y={y} width={w} height={h} rx={h / 2} className={tone.box} strokeWidth={isSel ? 2.5 : 1.5} />
              ) : (
                <rect x={x} y={y} width={w} height={h} rx={n.type === 'file' ? 6 : 10} className={tone.box} strokeWidth={isSel ? 2.5 : 1.2} strokeDasharray={n.type === 'file' && n.status !== 'written' ? '4 3' : undefined} />
              )}
              {n.type === 'gate' ? (
                <text x={x + w / 2} y={y + h / 2 + 4} textAnchor="middle" className={cn('text-[12px] font-semibold', tone.text)}>
                  {n.label.replace(/ \(Definition of Done\)$/, '')}
                </text>
              ) : n.type === 'file' ? (
                <text x={x + 10} y={y + h / 2 + 4} className="fill-ink-2 font-mono text-[11px]">
                  {name.length > 20 ? `${name.slice(0, 19)}…` : name}
                </text>
              ) : (
                <>
                  <text x={x + 10} y={y + 19} className="fill-ink text-[12.5px] font-semibold">
                    {name.length > 18 ? `${name.slice(0, 17)}…` : name}
                  </text>
                  <text x={x + 10} y={y + 35} className={cn('text-[11px]', tone.text)}>
                    {n.type === 'human' ? t('you approve') : sub ? (sub.length > 20 ? `${sub.slice(0, 19)}…` : sub) : t(tone.label).toLowerCase()}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function Legend() {
  const items: Tone[] = ['done', 'running', 'waiting', 'blocked', 'gate'];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
      <span className="font-semibold uppercase tracking-[0.05em]">{t('Status')}</span>
      {items.map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <svg width="14" height="10" aria-hidden="true">
            <rect x="0.5" y="0.5" width="13" height="9" rx="3" className={TONE_CLASS[k].box} />
          </svg>
          {t(TONE_CLASS[k].label)}
        </span>
      ))}
      <span className="font-semibold uppercase tracking-[0.05em]">{t('Edges')}</span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="22" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="22" y2="3" className="stroke-line-strong" strokeWidth="1.5" />
        </svg>
        {t('writes')}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="22" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="22" y2="3" className="stroke-line-strong" strokeWidth="1.5" strokeDasharray="4 4" />
        </svg>
        {t('reads')}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="22" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="22" y2="3" className="stroke-gold-ink" strokeWidth="1.5" />
        </svg>
        {t('gate unlocks')}
      </span>
    </div>
  );
}

export default function FeatureFlow() {
  const params = useParams();
  const org = params.org ?? null;
  const project = params.project ?? '';
  const feature = params.feature ?? '';
  const graph = useApi(() => workApi.graph(org, project, feature), [org, project, feature]);
  const cost = useApi(() => workApi.featureCost(org, project, feature), [org, project, feature]);
  const overview = useApi(() => workApi.projectOverview(org, project), [org, project]);
  const activity = useApi(() => workApi.activity({ org, project, feature, limit: 30 }), [org, project, feature]);
  useLiveReload(
    () => {
      graph.reload();
      cost.reload();
      overview.reload();
      activity.reload();
    },
    (e) => e.project === project && (e.company ?? null) === org && (!e.feature || e.feature === feature),
  );
  const [selected, setSelected] = useState<string | null>(null);

  const f = overview.data?.features.find((x) => x.slug === feature);
  const crumbs: Crumb[] = [
    ...(org ? [{ label: t('Organizations'), to: paths.home() }, { label: overview.data?.project.org_name ?? org, to: paths.org(org) }] : [{ label: t('Standalone projects'), to: paths.home() }]),
    { label: project, to: paths.project(org, project) },
    { label: f?.title ?? feature },
  ];
  const gates = overview.data?.approvals.filter((a) => a.feature === feature) ?? [];
  const waiting = gates.filter((a) => a.status === 'pending');
  const sel = graph.data?.nodes.find((n) => n.id === (selected ?? graph.data?.nodes.find((x) => toneOf(x) === 'running' || toneOf(x) === 'gate')?.id));

  return (
    <>
      <PageHeader
        crumbs={crumbs}
        title={f?.title ?? feature}
        description={
          f ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              <Badge tone={f.state === 'done' ? 'done' : f.state === 'blocked' ? 'danger' : 'live'} dot={f.state !== 'done'}>
                {stageLabel(f.state === 'done' ? 'done' : f.stage)}
              </Badge>
              {f.release ? <Badge>{t('Release {version}', { version: f.release })}</Badge> : null}
              <Badge>{laneLabel(f.lane)}</Badge>
              <Badge>{f.kind}</Badge>
              {waiting.map((a) => (
                <Badge key={a.id} tone="waiting">
                  {t('{gate} waits on you', { gate: approvalKindLabel(a) })}
                </Badge>
              ))}
              <span className="text-[13px] text-muted">
                {f.branch ? rich(t('Branch {branch} · opened {time}'), { branch: <code>{f.branch}</code>, time: relativeTime(f.created_at) }) : t('Opened {time}', { time: relativeTime(f.created_at) })}
              </span>
            </span>
          ) : (
            t("The item's path through its lane, with its gates and the agents on it.")
          )
        }
      />
      {graph.error && !graph.data ? <ErrorState message={graph.error} onRetry={graph.reload} /> : null}
      {graph.loading && !graph.data ? <LoadingState label={t('Loading the flow')} /> : null}
      {graph.data ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] items-stretch gap-5 xl:grid-cols-[minmax(0,2.2fr)_minmax(320px,1fr)]">
          <Card>
            <CardHeader title={t('Flow graph')} note={t('Agents, files and gates for this item. Select a node to inspect it.')} />
            {graph.data.nodes.length ? <Graph graph={graph.data} selected={sel?.id ?? null} onSelect={setSelected} /> : <EmptyState title={t('Nothing planned yet')} />}
            <Legend />
          </Card>
          <Inspector node={sel ?? null} graph={graph.data} overview={overview.data} feature={feature} reload={() => {
            graph.reload();
            overview.reload();
          }} />
        </div>
      ) : null}
      {cost.data ? <FeatureCost cost={cost.data} save={(max) => workApi.setFeatureLimit(org, project, feature, max)} onSaved={cost.reload} /> : null}
      {gates.length ? (
        <Card>
          <CardHeader title={t('Decisions on this item')} />
          <ScrollBox size="list" label={t('Decisions on this item, scrolls')} bleed>
          <ul className="m-0 list-none p-0">
            {gates.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line py-3">
                <span className="w-[112px] flex-none">
                  <Badge tone={a.status === 'pending' ? 'waiting' : a.status === 'approved' ? 'done' : a.status === 'withdrawn' ? undefined : 'danger'}>{approvalKindLabel(a)}</Badge>
                </span>
                <span className="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
                  <span className="font-semibold">{a.title}</span>
                  <span className="text-[13px] text-muted">
                    {a.status === 'pending' ? t('asked {time}', { time: relativeTime(a.requested_at) }) : decidedLine(a)}
                  </span>
                </span>
                <ApprovalActions approval={a} canDecide={a.canDecide} onDone={() => {
                  graph.reload();
                  cost.reload();
                  overview.reload();
                }} />
              </li>
            ))}
          </ul>
          </ScrollBox>
        </Card>
      ) : null}
      <Card>
        <CardHeader title={t('Events')} note={t('What happened on this item, newest first')} />
        {activity.data?.events.length ? <ActivityList events={activity.data.events} showWhere={false} /> : <p className="m-0 text-[13px] text-muted">{activity.error ?? t('No events yet.')}</p>}
      </Card>
    </>
  );
}

function Inspector({ node, graph, overview, feature, reload }: { node: GraphNode | null; graph: FeatureGraph; overview: ProjectOverview | undefined; feature: string; reload: () => void }) {
  if (!node) {
    return (
      <Card>
        <CardHeader title={t('Inspector')} />
        <p className="m-0 text-[13px] text-muted">{t('Select a node in the graph.')}</p>
      </Card>
    );
  }
  const tone = toneOf(node);
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  const reads = graph.edges.filter((e) => e.kind === 'reads' && e.to === node.id).map((e) => label(e.from));
  const writes = graph.edges.filter((e) => e.kind === 'writes' && e.from === node.id).map((e) => label(e.to));
  const writers = graph.edges.filter((e) => e.kind === 'writes' && e.to === node.id).map((e) => short(label(e.from)).name);
  const readers = graph.edges.filter((e) => e.kind === 'reads' && e.from === node.id).map((e) => short(label(e.to)).name);
  const agent = node.role ? overview?.agents.find((a) => a.role === node.role) : undefined;
  const progress = node.role ? overview?.features.find((f) => f.slug === feature)?.agents[node.role] : undefined;
  const gateKind = node.type === 'gate' ? node.id.replace(/^gate:/, '').toUpperCase() : '';
  const gateApprovals = node.type === 'gate' ? (overview?.approvals ?? []).filter((a) => a.feature === feature && a.kind.toUpperCase() === gateKind) : [];
  const { name, sub } = short(node.label);
  return (
    <Card>
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-col">
          <h2 className="m-0 font-display text-xl leading-[26px]">{name}</h2>
          {sub ? <span className="text-[13px] capitalize text-muted">{sub}</span> : <span className="text-[13px] text-muted">{node.type === 'file' ? t('File in the item folder') : node.type === 'human' ? t('You') : t('Gate')}</span>}
        </div>
        <Badge className="ms-auto" tone={tone === 'done' ? 'done' : tone === 'running' ? 'live' : tone === 'blocked' ? 'danger' : tone === 'gate' ? 'waiting' : 'neutral'} dot={tone === 'running'}>
          {t(TONE_CLASS[tone].label)}
        </Badge>
      </div>
      {agent ? (
        <p className="m-0 text-[13px] text-muted">
          {toolName(agent.runtime)} · {modelLabel(agent.tier)}
          {node.step ? ` · ${t('step {step}', { step: stageLabel(node.step).toLowerCase() })}` : ''}
        </p>
      ) : null}
      {progress ? (
        <p className="m-0 text-[13px]">
          {PROGRESS_LABELS[progress.status] ? t(PROGRESS_LABELS[progress.status] ?? '') : progress.status} {relativeTime(progress.at)}
          {progress.note ? <span className="text-muted">: {progress.note}</span> : null}
        </p>
      ) : null}
      {reads.length ? <NodeList title={t('Reads')} items={reads} /> : null}
      {writes.length ? <NodeList title={t('Writes')} items={writes} /> : null}
      {writers.length ? <NodeList title={t('Written by')} items={writers} plain /> : null}
      {readers.length ? <NodeList title={t('Read by')} items={readers} plain /> : null}
      {agent ? (
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('Cost on this project')}</span>
          <span className="text-[13px]">
            {t('{month} this month · {today} today', { month: usd(agent.spent_month_usd), today: usd(agent.spent_today_usd) })}
          </span>
        </div>
      ) : null}
      {gateApprovals.map((a) => (
        <div key={a.id} className="flex flex-col gap-2 rounded-btn border border-line bg-subtle p-3">
          <span className="text-[13px] font-semibold">{a.title}</span>
          <span className="text-xs text-muted">
            {a.status === 'pending' ? t('waits on you since {time}', { time: relativeTime(a.requested_at) }) : decidedLine({ status: a.status, decided_at: a.decided_at })}
          </span>
          <ApprovalActions approval={a} canDecide={a.canDecide} onDone={reload} />
        </div>
      ))}
      {node.type === 'gate' && !gateApprovals.length ? <p className="m-0 text-[13px] text-muted">{t('No request at this gate yet.')}</p> : null}
    </Card>
  );
}

function NodeList({ title, items, plain }: { title: string; items: string[]; plain?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-semibold uppercase tracking-[0.05em] text-muted">{title}</span>
      <ul data-scrollbox="" className="relative m-0 flex max-h-[160px] list-none flex-wrap gap-1.5 overflow-y-auto overscroll-contain p-0">
        {items.map((i) => (
          <li key={i} className={cn('rounded-md bg-band px-2 py-0.5 text-xs text-ink-2', !plain && 'font-mono')}>
            {plain ? i : short(i).name}
          </li>
        ))}
      </ul>
    </div>
  );
}
