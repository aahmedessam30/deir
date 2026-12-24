// The swimlanes of Communications: one lane per agent (or department), time running left to right.
// Each message is a vertical arrow from the sender's lane to the receiver's, coloured and dashed by kind;
// approvals and questions to the human are gold marks on the sender's lane; live work is a faience bar,
// time waiting on the human a dashed gold bar, a block an ochre bar. Selecting a message opens its thread.
// Time runs left to right in Arabic too: the timeline is dir="ltr" (lane labels use dir="auto").
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { t as tr } from '../../lib/i18n';
import type { CommAgent, CommMessage, WorkSpan } from './api';
import { hhmm, KIND_STYLE, laneOf, partyName, tickLabel, type Lane } from './model';
import { AgentIcon, useDepartmentColour } from '../agents/AgentCard';

const LABEL_W = 96;
const TOP = 24;
const ROW = 40;
const RIGHT = 18;

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.floor(entry?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const STATE_DOT: Record<Lane['state'], string> = { running: 'bg-faience', blocked: 'bg-ochre', waiting: 'bg-gold', idle: 'bg-line-strong' };

export function Swimlanes({
  lanes,
  messages,
  spans,
  agents,
  by,
  start,
  end,
  now,
  selectedId,
  cursor,
  onSelect,
}: {
  lanes: Lane[];
  messages: CommMessage[];
  spans: WorkSpan[];
  agents: Map<string, CommAgent>;
  by: 'agents' | 'departments';
  start: number;
  end: number;
  now: number;
  selectedId: string | undefined;
  cursor: number | null;
  onSelect: (m: CommMessage) => void;
}) {
  const [box, measured] = useWidth<HTMLDivElement>();
  const colour = useDepartmentColour();
  const deptOf = (key: string) => [...agents.values()].find((a) => `dept:${a.department}` === key);
  const width = Math.max(424, measured);
  const plotW = width - LABEL_W - RIGHT;
  const span = Math.max(1, end - start);
  const x = (t: number) => LABEL_W + ((Math.min(end, Math.max(start, t)) - start) / span) * plotW;
  const index = useMemo(() => new Map(lanes.map((l, i) => [l.key, i])), [lanes]);
  const laneY = (i: number) => TOP + i * ROW + ROW / 2;
  const height = TOP + lanes.length * ROW + 8;
  const faded = (t: number) => cursor !== null && t > cursor;

  const ticks = [0, 0.25, 0.5, 0.75].map((f) => start + f * span);
  const nowIn = now >= start && now <= end + 60_000;

  const gates = messages.filter((m) => m.kind === 'decision' && /^G\d$/.test(m.approval_kind ?? '') && m.status === 'approved');

  const items = messages.map((m) => {
    const t = Date.parse(m.at);
    const fi = index.get(laneOf(m.from, agents, by) ?? '');
    const ti = index.get(laneOf(m.to, agents, by) ?? '');
    return { m, t, fi, ti };
  });

  return (
    <div ref={box} dir="ltr" className="overflow-x-auto">
      <div className="relative" style={{ width, height }}>
        <svg aria-hidden="true" width={width} height={height} className="absolute inset-0 overflow-visible">
          {lanes.map((l, i) => (
            <line key={l.key} x1="0" x2={width} y1={TOP + i * ROW} y2={TOP + i * ROW} stroke="var(--line)" strokeWidth="1" />
          ))}
          {ticks.slice(1).map((t) => (
            <line key={t} x1={x(t)} x2={x(t)} y1={TOP} y2={height - 8} stroke="var(--line-strong)" strokeWidth="1.5" strokeDasharray="3 4" strokeLinecap="round" />
          ))}
          {spans.map((s, i) => {
            const li = index.get(laneOf(s.agent, agents, by) ?? '');
            if (li === undefined) return null;
            const s0 = Date.parse(s.start);
            const s1 = s.end ? Date.parse(s.end) : now;
            if (s1 < start || s0 > end) return null;
            const x0 = x(s0);
            const w = Math.max(6, x(s1) - x0);
            const y = TOP + li * ROW + 9;
            const style =
              s.state === 'running'
                ? { fill: 'var(--faience-bg)', stroke: 'var(--faience)', dash: undefined, opacity: 1 }
                : s.state === 'blocked'
                  ? { fill: 'var(--ochre-bg)', stroke: 'var(--ochre)', dash: undefined, opacity: 1 }
                  : { fill: 'var(--band)', stroke: 'var(--gold-ink)', dash: '3 2', opacity: 0.9 };
            return (
              <rect key={`${s.agent}-${s.start}-${i}`} x={x0} y={y} width={w} height={22} rx="5" fill={style.fill} stroke={style.stroke} strokeDasharray={style.dash} opacity={faded(s0) ? 0.25 : style.opacity}>
                <title>{s.end ? tr('{name}: {state} from {start} to {end}', { name: partyName(s.agent, agents), state: tr(s.state), start: hhmm(s0), end: hhmm(s1) }) : tr('{name}: {state} from {start}, still going', { name: partyName(s.agent, agents), state: tr(s.state), start: hhmm(s0) })}</title>
              </rect>
            );
          })}
          {gates.map((g) => (
            <g key={`gate-${g.id}`} opacity={faded(Date.parse(g.at)) ? 0.3 : 1}>
              <line x1={x(Date.parse(g.at))} x2={x(Date.parse(g.at))} y1={TOP} y2={height - 8} stroke="var(--gold-ink)" strokeWidth="1.5" strokeDasharray="2 3" />
              <text x={x(Date.parse(g.at)) + 4} y={TOP + 11} fontSize="11" fontWeight="700" fill="var(--gold-ink)">
                {g.approval_kind}
              </text>
            </g>
          ))}
          {nowIn ? <line x1={x(now)} x2={x(now)} y1={TOP - 6} y2={height - 8} stroke="var(--faience)" strokeWidth="1.5" /> : null}
          {cursor !== null ? <line x1={x(cursor)} x2={x(cursor)} y1={TOP - 6} y2={height - 8} stroke="var(--lapis)" strokeWidth="2" /> : null}
          {items.map(({ m, t, fi, ti }) => {
            if (fi === undefined) return null;
            const st = KIND_STYLE[m.kind];
            const cx = x(t);
            const y1 = laneY(fi);
            const op = faded(t) ? 0.2 : 1;
            const sel = m.id === selectedId;
            if (ti !== undefined && ti !== fi) {
              const y2 = laneY(ti);
              return (
                <g key={m.id} opacity={op}>
                  {sel ? <rect x={cx - 9} y={Math.min(y1, y2) - 9} width="18" height={Math.abs(y2 - y1) + 18} rx="9" fill="var(--lapis-bg)" stroke="var(--lapis)" strokeWidth="2" /> : null}
                  <line x1={cx} x2={cx} y1={y1} y2={y2} stroke={st.stroke} strokeWidth={sel ? 3 : 2} strokeDasharray={st.dash} strokeLinecap="round" />
                  <circle cx={cx} cy={y2} r="3.5" fill={st.stroke} />
                </g>
              );
            }
            if (m.to === 'human' && (m.kind === 'approval' || m.kind === 'question')) {
              return (
                <g key={m.id} opacity={op}>
                  {sel ? <circle cx={cx} cy={y1} r="12" fill="var(--lapis-bg)" stroke="var(--lapis)" strokeWidth="2" /> : null}
                  {m.kind === 'approval' ? (
                    <polygon points={`${cx},${y1 - 8} ${cx + 8},${y1} ${cx},${y1 + 8} ${cx - 8},${y1}`} fill={m.needs_you ? 'var(--gold)' : 'var(--gold-bg)'} stroke="var(--gold-ink)" strokeWidth={m.needs_you ? 0 : 1.5} />
                  ) : (
                    <circle cx={cx} cy={y1} r="5.5" fill="var(--surface)" stroke="var(--gold)" strokeWidth="3" />
                  )}
                </g>
              );
            }
            return (
              <g key={m.id} opacity={op}>
                {sel ? <circle cx={cx} cy={y1} r="10" fill="var(--lapis-bg)" stroke="var(--lapis)" strokeWidth="2" /> : null}
                <circle cx={cx} cy={y1} r={m.kind === 'status' ? 3 : 4} fill={m.kind === 'status' ? 'var(--surface)' : st.stroke} stroke={st.stroke} strokeWidth="1.5" />
              </g>
            );
          })}
        </svg>
        {lanes.map((l, i) => (
          <div key={l.key} className="absolute left-0 flex h-4 items-center gap-[5px] text-xs font-semibold leading-4 text-ink-2" style={{ top: TOP + i * ROW + 12, width: LABEL_W - 6 }}>
            <span aria-hidden="true" className={cn('size-[7px] flex-none rounded-full', STATE_DOT[l.state])} />
            {by === 'agents' && agents.get(l.key) ? (
              <AgentIcon role={l.key} colour={colour(agents.get(l.key)!.department, agents.get(l.key)!.order, agents.get(l.key)!.department_colour)} size={18} />
            ) : by === 'departments' && deptOf(l.key) ? (
              <span aria-hidden="true" className="h-3.5 w-1 flex-none rounded-full" style={{ background: colour(deptOf(l.key)!.department, deptOf(l.key)!.order, deptOf(l.key)!.department_colour) }} />
            ) : null}
            <span dir="auto" className="truncate" title={l.label}>
              {l.label}
            </span>
          </div>
        ))}
        {ticks.map((t) => (
          <div key={t} className="absolute top-0.5 w-14 text-center font-mono text-[11px] leading-[14px] text-muted" style={{ left: x(t) - 28 }}>
            {tickLabel(t, span)}
          </div>
        ))}
        {nowIn ? (
          <div className="absolute top-0.5 w-8 text-center text-[11px] font-bold leading-[14px] text-faience" style={{ left: Math.min(width - 32, x(now) - 16) }}>
            {tr('now')}
          </div>
        ) : (
          <div className="absolute top-0.5 w-14 text-center font-mono text-[11px] leading-[14px] text-muted" style={{ left: Math.min(width - 56, x(end) - 28) }}>
            {tickLabel(end, span)}
          </div>
        )}
        {items.map(({ m, t, fi, ti }) => {
          if (fi === undefined) return null;
          const cx = x(t);
          const y1 = laneY(fi);
          const y2 = ti !== undefined ? laneY(ti) : y1;
          const top = Math.min(y1, y2) - 9;
          const vars = { time: hhmm(t), kind: tr(KIND_STYLE[m.kind].label), from: partyName(m.from, agents), to: partyName(m.to, agents) };
          const said = m.to ? tr('{time}, {kind} from {from} to {to}', vars) : tr('{time}, {kind} from {from}', vars);
          const label = m.needs_you ? `${said}${tr(', ')}${tr('waits on you')}` : said;
          return (
            <button
              key={m.id}
              type="button"
              data-message-id={m.id}
              aria-label={label}
              aria-pressed={m.id === selectedId}
              title={`${label}: ${m.text}`}
              onClick={() => onSelect(m)}
              className="absolute cursor-pointer rounded-[9px] border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-lapis"
              style={{ left: cx - 8, top, width: 16, height: Math.abs(y2 - y1) + 18 }}
            />
          );
        })}
      </div>
    </div>
  );
}
