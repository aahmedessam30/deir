// Parts of the Communications screen: avatars, the pulse, the communications map, the "Needs you" list,
// the selected message and the thread view (mockups: Comms.dc.html, CommsThread.dc.html).
import { ScrollBox, ShowMore, useStepped } from '../ui/scroll';
import { FileCode2, Play } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { Badge } from '../ui/badge';
import { Button, ButtonLink } from '../ui/button';
import { cn } from '../../lib/cn';
import { formatNumber, intlLocale, t, tp } from '../../lib/i18n';
import { paths } from '../../lib/paths';
import { type CommAgent, type CommMessage, type PendingApproval } from './api';
import { Eyebrow } from '../setup/common';
import { ago, chipOf, hhmm, inputOf, KIND_STYLE, partyInitial, partyName, pulseBuckets, tickLabel, type AgentState } from './model';
import { roleLabel } from '../../lib/labels';
import { approvalKindLabel } from '../work/ui';
import { ApprovalActions } from '../work/ApprovalActions';
import { AgentIcon, useDepartmentColour } from '../agents/AgentCard';

const STATE_RING: Record<AgentState, string> = {
  running: 'border-faience bg-faience-bg',
  blocked: 'border-ochre bg-ochre-bg',
  waiting: 'border-gold bg-surface',
  idle: 'border-line-strong bg-surface',
};

/** English; translated with t() where shown. */
const STATE_LABEL: Record<AgentState, string> = { running: 'running', blocked: 'blocked', waiting: 'waiting on you', idle: 'idle' };
const STATE_LEGEND: Record<AgentState, string> = { running: 'Running', blocked: 'Blocked', waiting: 'Waits on you', idle: 'Idle' };

/** The ring of an agent's icon by its state (no ring when idle). */
const STATE_EDGE: Record<AgentState, string> = { running: 'border-faience', blocked: 'border-ochre', waiting: 'border-gold', idle: 'border-transparent' };

/**
 * An agent: its role's icon in its department's colour, as on the project page, in a ring that says its state.
 * You (and Deir itself) keep the round initial.
 */
export function Avatar({ party, agents, state = 'idle', size = 26, gold }: { party: string; agents: Map<string, CommAgent>; state?: AgentState; size?: 26 | 28 | 44; gold?: boolean }) {
  const colour = useDepartmentColour();
  const human = party === 'human';
  const a = human ? undefined : agents.get(party);
  if (a) {
    const px = size === 44 ? 44 : size === 28 ? 28 : 26;
    return (
      <span aria-hidden="true" className={cn('box-border flex flex-none items-center justify-center border-2', px === 44 ? 'rounded-[13px]' : 'rounded-[9px]', gold ? 'border-gold' : STATE_EDGE[state])} style={{ width: px, height: px }}>
        <AgentIcon role={a.key} colour={colour(a.department, a.order, a.department_colour)} size={px - 4} />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'box-border flex flex-none items-center justify-center rounded-full font-display',
        size === 44 ? 'size-11 border-[3px] text-[17px]' : size === 28 ? 'size-7 border-[2.5px] text-[13px]' : 'size-[26px] border-[2.5px] text-xs',
        human ? 'border-gold bg-gold text-on-gold' : gold ? 'border-gold bg-surface' : STATE_RING[state],
      )}
    >
      {partyInitial(party, agents)}
    </span>
  );
}

function KindBadge({ kind }: { kind: CommMessage['kind'] }) {
  return <Badge tone={KIND_STYLE[kind].tone}>{t(KIND_STYLE[kind].label)}</Badge>;
}

/** The type chip's line sample: colour and dash of the kind. */
export function KindLine({ kind, width = 22 }: { kind: CommMessage['kind']; width?: number }) {
  const st = KIND_STYLE[kind];
  return (
    <svg aria-hidden="true" width={width} height="8" viewBox={`0 0 ${width} 8`} className="flex-none">
      <path d={`M 1 4 L ${width - 1} 4`} stroke={st.stroke} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={st.dash} fill="none" />
    </svg>
  );
}

// ---- Pulse ----

export function Pulse({
  messages,
  start,
  end,
  now,
  live,
  cursor,
  onCursor,
}: {
  messages: CommMessage[];
  start: number;
  end: number;
  now: number;
  live: boolean;
  cursor: number | null;
  onCursor: (t: number) => void;
}) {
  const buckets = useMemo(() => pulseBuckets(messages, start, end), [messages, start, end]);
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const busiest = buckets.reduce((a, b) => (b.count > a.count ? b : a), buckets[0] ?? { t: start, count: 0, gold: false, red: false });
  const span = end - start;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => start + f * span);
  const w = 600 / buckets.length;
  return (
    <section aria-label={t('Event pulse')} className="flex flex-col gap-2 rounded-card border border-line bg-surface px-[18px] py-3 shadow-card">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <Eyebrow>{t('Pulse')}</Eyebrow>
        <span className="text-[13px] text-muted">{t('Messages over time. Gold: waits on you. Red: block.')}</span>
        <span className="ms-auto flex flex-wrap items-center gap-2.5">
          {live ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-faience">
                <span aria-hidden="true" className="live-dot size-2 rounded-full bg-faience" />
                {t('Live · {time}', { time: hhmm(now) })}
              </span>
              <span className="text-[13px] text-muted">{t('Switch to Replay to scrub back in time.')}</span>
            </>
          ) : (
            <span className="text-[13px] font-semibold text-lapis-ink">{t('Replay at {time}', { time: cursor ? tickLabel(cursor, span) : '—' })}</span>
          )}
        </span>
      </div>
      <svg
        role="img"
        aria-label={`${t('Messages from {start} to {end}.', { start: tickLabel(start, span), end: tickLabel(end, span) })} ${busiest.count ? t('Busiest at {time} with {count}.', { time: tickLabel(busiest.t, span), count: formatNumber(busiest.count) }) : t('None yet.')}`}
        viewBox="0 0 600 48"
        preserveAspectRatio="none"
        className="block h-16 w-full"
      >
        {buckets.map((b, i) =>
          b.count ? (
            <rect
              key={i}
              x={i * w + 1.5}
              y={48 - Math.max(4, (b.count / max) * 44)}
              width={Math.max(1, w - 3)}
              height={Math.max(4, (b.count / max) * 44)}
              rx="1.5"
              fill={b.red ? 'var(--ochre)' : b.gold ? 'var(--gold)' : 'var(--lapis)'}
              fillOpacity={b.red || b.gold ? 1 : 0.55}
              opacity={cursor !== null && b.t > cursor ? 0.3 : 1}
            />
          ) : null,
        )}
        <line x1="0" x2="600" y1="47.5" y2="47.5" stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {cursor !== null ? <line x1={((cursor - start) / span) * 600} x2={((cursor - start) / span) * 600} y1="0" y2="48" stroke="var(--lapis)" strokeWidth="2" vectorEffect="non-scaling-stroke" /> : null}
      </svg>
      {cursor !== null ? (
        <input
          type="range"
          dir="ltr"
          aria-label={t('Replay time')}
          min={start}
          max={end}
          step={Math.max(1000, Math.round(span / 600))}
          value={cursor}
          onChange={(e) => onCursor(Number(e.target.value))}
          className="w-full accent-[var(--lapis)]"
        />
      ) : null}
      <div aria-hidden="true" dir="ltr" className="flex justify-between font-mono text-[11px] text-muted">
        {ticks.map((t) => (
          <span key={t}>{tickLabel(t, span)}</span>
        ))}
      </div>
    </section>
  );
}

// ---- Communications map ----

interface Node {
  key: string;
  x: number;
  y: number;
}

export function CommsMap({
  messages,
  agentKeys,
  agents,
  states,
  now,
  selectedAgent,
  onAgent,
  waiting,
}: {
  messages: CommMessage[];
  agentKeys: string[];
  agents: Map<string, CommAgent>;
  states: Map<string, AgentState>;
  now: number;
  selectedAgent: string;
  onAgent: (key: string) => void;
  waiting: number;
}) {
  const W = 328;
  const H = 420;
  const hasHuman = messages.some((m) => m.from === 'human' || m.to === 'human') || waiting > 0;
  const nodes = useMemo<Node[]>(() => {
    const keys = agentKeys.slice(0, 14);
    const center = keys.includes('chief-of-staff') ? 'chief-of-staff' : keys[0];
    const ring = keys.filter((k) => k !== center);
    const out: Node[] = [];
    if (center) out.push({ key: center, x: 164, y: 200 });
    ring.forEach((k, i) => {
      // Around the centre, leaving the top for "You".
      const a = ((30 + (300 * (i + 0.5)) / Math.max(1, ring.length)) * Math.PI) / 180;
      out.push({ key: k, x: 164 + 124 * Math.sin(a), y: 214 - 156 * Math.cos(a) });
    });
    if (hasHuman) out.push({ key: 'human', x: 164, y: 34 });
    return out;
  }, [agentKeys, hasHuman]);
  const pos = new Map(nodes.map((n) => [n.key, n]));

  const edges = useMemo(() => {
    const map = new Map<string, { a: string; b: string; count: number; kinds: Map<string, number>; recent: boolean }>();
    for (const m of messages) {
      if (!m.to || m.from === m.to || m.from === 'deir') continue;
      const [a, b] = [m.from, m.to].sort() as [string, string];
      const k = `${a}|${b}`;
      const e = map.get(k) ?? { a, b, count: 0, kinds: new Map<string, number>(), recent: false };
      e.count++;
      e.kinds.set(chipOf(m.kind), (e.kinds.get(chipOf(m.kind)) ?? 0) + 1);
      if (now - Date.parse(m.at) < 3 * 60_000) e.recent = true;
      map.set(k, e);
    }
    return [...map.values()];
  }, [messages, now]);

  const summary = edges
    .slice()
    .sort((x, y) => y.count - x.count)
    .slice(0, 4)
    .map((e) => t('{a} and {b} {count}', { a: partyName(e.a, agents), b: partyName(e.b, agents), count: formatNumber(e.count) }))
    .join(t(', '));

  return (
    <section aria-label={t('Communications map')} className="box-border flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-4 shadow-card [flex:33_1_361px]">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 font-display text-xl leading-[26px]">{t('Communications map')}</h2>
        <span className="text-[13px] text-muted">{t('Agents by role, the chief of staff in the middle. Select an agent to filter.')}</span>
      </div>
      {nodes.length ? (
        <div className="overflow-x-auto">
          {/* The map is drawn left to right in both languages. */}
          <div dir="ltr" className="relative mx-auto" style={{ width: W, height: H }}>
            <svg role="img" aria-label={summary ? t('Messages in view: {summary}.', { summary }) : t('Messages in view.')} width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="absolute inset-0">
              {edges.map((e) => {
                const a = pos.get(e.a);
                const b = pos.get(e.b);
                if (!a || !b) return null;
                const kind = [...e.kinds.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] as CommMessage['kind'];
                const st = KIND_STYLE[kind];
                const width = e.count >= 6 ? 6 : e.count >= 3 ? 4 : e.count >= 2 ? 2.5 : 1.5;
                return (
                  <g key={`${e.a}|${e.b}`}>
                    <path d={`M ${a.x} ${a.y} L ${b.x} ${b.y}`} stroke={st.stroke} strokeWidth={width} strokeLinecap="round" strokeDasharray={st.dash} fill="none" />
                    {e.recent ? <circle className="live-dot" cx={(a.x + b.x) / 2} cy={(a.y + b.y) / 2} r="4" fill="var(--faience)" stroke="var(--surface)" strokeWidth="1.5" /> : null}
                  </g>
                );
              })}
            </svg>
            {nodes.map((n) => {
              const state = n.key === 'human' ? 'idle' : (states.get(n.key) ?? 'idle');
              const name = partyName(n.key, agents);
              const role = n.key === 'human' ? (waiting ? tp(waiting, '{n} item waits on you', '{n} items wait on you') : t('you')) : t('{role}, {state}', { role: roleLabel(agents.get(n.key)?.key ?? n.key), state: t(STATE_LABEL[state]) });
              const on = selectedAgent === n.key;
              return (
                <div key={n.key}>
                  <button
                    type="button"
                    aria-label={`${name}${t(', ')}${role}`}
                    aria-pressed={n.key === 'human' ? undefined : on}
                    disabled={n.key === 'human'}
                    onClick={() => onAgent(n.key)}
                    className={cn('absolute flex size-11 cursor-pointer items-center justify-center rounded-full p-0 disabled:cursor-default', on && 'outline outline-2 outline-offset-2 outline-lapis')}
                    style={{ left: n.x - 22, top: n.y - 22 }}
                  >
                    <Avatar party={n.key} agents={agents} state={state} size={44} />
                  </button>
                  <div className="absolute flex w-20 justify-center text-xs font-semibold leading-4 text-ink-2" style={{ left: n.x - 40, top: n.y + 25 }}>
                    <span className="rounded bg-surface px-1">{name}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('No agents in this view yet.')}</p>
      )}
      <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 border-t border-line pt-2.5 text-xs text-ink-2">
        {(['running', 'idle', 'blocked', 'waiting'] as const).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('box-border size-3 rounded-full border-2', STATE_RING[s])} />
            {t(STATE_LEGEND[s])}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="live-dot size-2 rounded-full bg-faience" />
          {t('Message in the last minutes')}
        </span>
      </div>
    </section>
  );
}

// ---- Needs you ----

export function NeedsYou({
  approvals,
  questions,
  agents,
  now,
  onChanged,
  threadLink,
}: {
  approvals: PendingApproval[];
  questions: CommMessage[];
  agents: Map<string, CommAgent>;
  now: number;
  onChanged: () => void;
  threadLink: (m: CommMessage) => string;
}) {
  const total = approvals.length + questions.length;
  if (!total) return null;
  return (
    <div className="sticky top-0 z-[1] rounded-xl border border-line-strong bg-gold-bg px-3 pb-1 pt-2.5">
      <div className="flex items-center gap-2">
        <span className="text-[13px] font-bold text-gold-ink">{t('Needs you')}</span>
        <span className="text-xs text-muted">{t('{count} in this view', { count: formatNumber(total) })}</span>
        <Link to={paths.approvals()} className="ms-auto text-[13px] font-semibold no-underline">
          {t('All approvals')}
        </Link>
      </div>
      <ScrollBox size="short" label={t('Needs you, scrolls')} className="mt-2 max-h-[240px]">
      <ul className="m-0 list-none p-0">
        {approvals.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-line py-[9px]">
            <Avatar party={a.requested_by} agents={agents} gold size={28} />
            <span className="flex min-w-0 flex-col gap-px [flex:1_1_180px]">
              <span className="text-[13px] font-semibold leading-[18px]">{a.title}</span>
              <span className="text-xs text-muted">
                {partyName(a.requested_by, agents)} · {approvalKindLabel(a)} · {ago(a.requested_at, now)}
              </span>
            </span>
            <span className="flex flex-none flex-wrap items-start gap-1.5">
              {a.canDecide ? <ApprovalActions approval={{ id: a.id, title: a.title, status: 'pending' }} canDecide onDone={onChanged} /> : null}
              <ButtonLink size="sm" to={paths.approvals()}>
                {t('Open')}
              </ButtonLink>
            </span>
          </li>
        ))}
        {questions.map((q) => (
          <li key={q.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-line py-[9px]">
            <Avatar party={q.from} agents={agents} gold size={28} />
            <span className="flex min-w-0 flex-col gap-px [flex:1_1_180px]">
              <span className="text-[13px] font-semibold leading-[18px]">{q.text}</span>
              <span className="text-xs text-muted">
                {partyName(q.from, agents)} · {t('question')} · {ago(q.at, now)} · {t('answer in chat')}
              </span>
            </span>
            <ButtonLink size="sm" to={threadLink(q)}>
              {t('Thread')}
            </ButtonLink>
          </li>
        ))}
      </ul>
      </ScrollBox>
    </div>
  );
}

// ---- Selected message ----

export function MessageDetail({
  message,
  all,
  agents,
  featureTitle,
  threadHref,
  onThread,
  plain,
}: {
  message: CommMessage | undefined;
  all: CommMessage[];
  agents: Map<string, CommAgent>;
  featureTitle: (m: CommMessage) => string | undefined;
  threadHref?: string;
  onThread: boolean;
  /** Inside the drawer: no card of its own. */
  plain?: boolean;
}) {
  return (
    <aside aria-label={t('Selected message')} className={cn('box-border flex min-w-0 flex-col gap-3', plain ? 'px-1' : 'rounded-card border border-line bg-surface p-4 shadow-card [flex:25_1_260px]')}>
      {!message ? (
        <>
          <Eyebrow>{t('Message')}</Eyebrow>
          <p className="m-0 text-[13px] text-muted">{t('Select a message in the swimlanes or the thread to see it here.')}</p>
        </>
      ) : (
        <MessageBody message={message} all={all} agents={agents} featureTitle={featureTitle(message)} threadHref={threadHref} onThread={onThread} />
      )}
    </aside>
  );
}

function MessageBody({ message: m, all, agents, featureTitle, threadHref, onThread }: { message: CommMessage; all: CommMessage[]; agents: Map<string, CommAgent>; featureTitle: string | undefined; threadHref?: string; onThread: boolean }) {
  const input = inputOf(m, all);
  return (
    <>
      <div className="flex items-center gap-2">
        <Eyebrow>{t('Message')}</Eyebrow>
        <span className="ms-auto">
          <KindBadge kind={m.kind} />
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
          <Avatar party={m.from} agents={agents} />
          {partyName(m.from, agents)}
          {m.session_name ? <span className="text-xs font-normal text-muted">· <bdi>{m.session_name}</bdi></span> : null}
        </span>
        {m.to ? (
          <>
            <span aria-hidden="true" className="inline-block text-muted rtl:-scale-x-100">
              →
            </span>
            <span className="sr-only">{t('to')}</span>
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
              <Avatar party={m.to} agents={agents} />
              {partyName(m.to, agents)}
            </span>
          </>
        ) : null}
      </div>
      <span className="text-xs leading-[17px] text-muted">
        <span className="font-mono">{new Date(m.at).toLocaleString(intlLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</span>
        {featureTitle ? ` · ${featureTitle}` : ''}
        {m.ref ? ` · ${m.ref}` : ''}
        {` · ${m.project}`}
      </span>
      <p className="m-0 text-sm leading-5 [overflow-wrap:anywhere]">{m.text || <span className="text-muted">{t('No note.')}</span>}</p>
      {m.needs_you ? <Badge tone="waiting">{t('Waits on you')}</Badge> : null}
      {m.files.length ? (
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          <Eyebrow>{t('Files')}</Eyebrow>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {m.files.map((f) => (
              <li key={f} className="inline-flex items-center gap-1 font-mono text-[11.5px] font-medium [overflow-wrap:anywhere]">
                <FileCode2 aria-hidden="true" className="size-3 flex-none" />
                {f}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {input ? (
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          <Eyebrow>{t('Input received from previous step')}</Eyebrow>
          <div className="flex flex-col gap-1 rounded-[10px] border border-line bg-subtle px-3 py-2.5">
            <span className="text-xs text-muted">
              {partyName(input.from, agents)} · {t(KIND_STYLE[input.kind].label)} · {hhmm(input.at)}
            </span>
            <span className="text-[13px] leading-[19px]">{input.text || t('No note.')}</span>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 border-t border-line pt-3">
        {!onThread && threadHref ? (
          <ButtonLink size="sm" variant="primary" to={threadHref}>
            {t('Open thread')}
          </ButtonLink>
        ) : null}
        {m.feature ? (
          <ButtonLink size="sm" to={paths.feature(m.org, m.project, m.feature)}>
            {t('Open in feature flow')}
          </ButtonLink>
        ) : (
          <ButtonLink size="sm" to={paths.project(m.org, m.project)}>
            {t('Open project')}
          </ButtonLink>
        )}
      </div>
    </>
  );
}

// ---- Thread ----

export function ThreadMessages({
  title,
  note,
  messages,
  agents,
  selectedId,
  onSelect,
  cursor,
  onPlay,
}: {
  title: string;
  note: string;
  messages: CommMessage[];
  agents: Map<string, CommAgent>;
  selectedId: string | undefined;
  onSelect: (m: CommMessage) => void;
  cursor: number | null;
  onPlay?: () => void;
}) {
  const right = messages[0]?.from;
  const step = useStepped(messages, 100, title);
  const cut = cursor === null ? -1 : messages.findIndex((m) => Date.parse(m.at) > cursor);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="text-[15px] font-semibold">{title}</span>
        <span className="text-xs text-muted">{note}</span>
        {cursor !== null && onPlay ? (
          <Button size="sm" variant="ghost" className="ms-auto" onClick={onPlay} aria-label={t('Play from {time}', { time: hhmm(cursor) })}>
            <Play aria-hidden="true" className="size-4" /> {t('Play')}
          </Button>
        ) : null}
      </div>
      {messages.length === 0 ? <p className="m-0 text-[13px] text-muted">{t('No messages in this thread yet.')}</p> : null}
      <ScrollBox size="feed" label={t('Thread, scrolls')} className="-me-2 pe-2">
      <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
        {step.shown.map((m, i) => {
          const sel = m.id === selectedId;
          const faded = cursor !== null && Date.parse(m.at) > cursor;
          return (
            <li key={m.id} className={cn('flex flex-col gap-2.5', m.from === right ? 'items-end' : 'items-start')}>
              {i === cut && cut > 0 ? (
                <div className="flex w-full items-center gap-2.5 text-xs text-muted">
                  <span aria-hidden="true" className="h-0 flex-auto border-t-2 border-lapis" />
                  {t('Replay is at {time} · later messages faded', { time: hhmm(cursor ?? 0) })}
                  <span aria-hidden="true" className="h-0 flex-auto border-t-2 border-lapis" />
                </div>
              ) : null}
              <article
                aria-current={sel ? 'true' : undefined}
                onClick={() => onSelect(m)}
                className={cn(
                  'box-border flex max-w-[86%] cursor-pointer flex-col gap-1.5 rounded-xl px-3 py-2.5',
                  sel ? 'border-2 border-lapis' : 'border border-line',
                  m.kind === 'review' ? 'bg-lapis-bg' : m.kind === 'block' ? 'bg-ochre-bg' : m.needs_you || m.kind === 'approval' ? 'bg-gold-bg' : 'bg-band',
                  faded && 'opacity-50',
                )}
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                  <Avatar party={m.from} agents={agents} />
                  <b className="text-[13px] font-semibold">{partyName(m.from, agents)}</b>
                  {m.to ? <span className="text-xs text-muted">{t('to {name}', { name: partyName(m.to, agents) })}</span> : null}
                  {m.session_name ? <span className="text-xs text-muted" title={t('Session')}>· <bdi>{m.session_name}</bdi></span> : null}
                  <span className="font-mono text-[11.5px] text-muted">{hhmm(m.at)}</span>
                  <span className="ms-auto">
                    <KindBadge kind={m.kind} />
                  </span>
                </div>
                <p className="m-0 text-[13px] leading-[19px] [overflow-wrap:anywhere]">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect(m);
                    }}
                    className="cursor-pointer border-0 bg-transparent p-0 text-start text-inherit">
                    {m.text || <span className="text-muted">{t('No note.')}</span>}
                  </button>
                </p>
                {m.files.length || m.ref ? (
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {m.files.map((f) => (
                      <span key={f} className="inline-flex items-center gap-1 font-mono text-[11.5px] font-medium text-lapis-ink [overflow-wrap:anywhere]">
                        <FileCode2 aria-hidden="true" className="size-3 flex-none" />
                        {f.split('/').pop()}
                      </span>
                    ))}
                    {m.ref ? <span className="font-mono text-[11.5px] font-medium text-lapis-ink">{m.ref}</span> : null}
                  </div>
                ) : null}
              </article>
            </li>
          );
        })}
        <ShowMore as="li" rest={step.rest} more={step.more} />
      </ol>
      </ScrollBox>
    </div>
  );
}
