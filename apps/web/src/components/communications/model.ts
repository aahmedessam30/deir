// Pure helpers of the Communications screen: how each kind of message looks, names, time windows and
// the lane layout. No React here. Labels in the constants stay English; the screen shows them with t().
import { departmentName } from '../../lib/department-name';
import { intlLocale, t, tp } from '../../lib/i18n';
import type { CommAgent, CommKind, CommMessage, WorkSpan } from './api';

/** How a kind of message is drawn: colour (a token), dash, badge tone and label. */
export interface KindStyle {
  label: string;
  stroke: string;
  dash?: string;
  tone: 'neutral' | 'waiting' | 'live' | 'done' | 'danger' | 'action';
}

export const KIND_STYLE: Record<CommKind, KindStyle> = {
  handoff: { label: 'Handoff', stroke: 'var(--faience)', tone: 'neutral' },
  review: { label: 'Review comment', stroke: 'var(--lapis)', tone: 'action' },
  question: { label: 'Question', stroke: 'var(--violet, #7a5ab8)', dash: '2 4', tone: 'neutral' },
  approval: { label: 'Approval request', stroke: 'var(--gold-ink)', dash: '6 4', tone: 'waiting' },
  block: { label: 'Block', stroke: 'var(--ochre)', tone: 'danger' },
  status: { label: 'Status', stroke: 'var(--faint)', dash: '1 3', tone: 'neutral' },
  decision: { label: 'Decision', stroke: 'var(--malachite)', tone: 'done' },
  message: { label: 'Message', stroke: 'var(--ink-2)', dash: '4 3', tone: 'neutral' },
};

/** The type chips of the filter bar, in the mockup's order. "message" goes with Status. */
export const TYPE_CHIPS: { key: CommKind; label: string }[] = [
  { key: 'handoff', label: 'Handoff' },
  { key: 'review', label: 'Review comment' },
  { key: 'question', label: 'Question' },
  { key: 'approval', label: 'Approval request' },
  { key: 'block', label: 'Block' },
  { key: 'status', label: 'Status' },
  { key: 'decision', label: 'Decision' },
];

export function chipOf(kind: CommKind): CommKind {
  return kind === 'message' ? 'status' : kind;
}

export const RANGES = [
  { value: '15m', label: '15m', ms: 15 * 60_000 },
  { value: '1h', label: '1h', ms: 60 * 60_000 },
  { value: '24h', label: '24h', ms: 24 * 60 * 60_000 },
  { value: 'all', label: 'All', ms: 0 },
] as const;
export type RangeKey = (typeof RANGES)[number]['value'];

export function rangeMs(r: RangeKey): number {
  return RANGES.find((x) => x.value === r)?.ms ?? 0;
}

/** HH:MM in the person's time zone. */
export function hhmm(t: number | string, withSeconds = false): string {
  const d = new Date(t);
  return d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit', ...(withSeconds ? { second: '2-digit' } : {}), hour12: false });
}

/** "5 min", "2 h", "3 d": how long ago. */
export function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return t('now');
  const m = Math.round(s / 60);
  if (m < 60) return tp(m, '{n} min', '{n} min');
  const h = Math.round(m / 60);
  if (h < 48) return tp(h, '{n} h', '{n} h');
  return tp(Math.round(h / 24), '{n} d', '{n} d');
}

/** A time label that fits the window: HH:MM within a day, else day and time. */
export function tickLabel(t: number, spanMs: number): string {
  if (spanMs <= 36 * 3600_000) return hhmm(t);
  return new Date(t).toLocaleString(intlLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Display name of a party: the agent's name, "You" for the human, "Deir" for the system. */
export function partyName(key: string | null | undefined, agents: Map<string, CommAgent>): string {
  if (!key) return '';
  if (key === 'human') return t('You');
  if (key === 'deir') return 'Deir';
  return agents.get(key)?.name ?? key.replace(/-/g, ' ');
}

/** Initial letter for an avatar. */
export function partyInitial(key: string, agents: Map<string, CommAgent>): string {
  if (key === 'human') return t('You').slice(0, 1).toUpperCase();
  return partyName(key, agents).slice(0, 1).toUpperCase() || '?';
}

export type AgentState = 'running' | 'blocked' | 'waiting' | 'idle';

/** Each agent's state now, from the open work spans (waiting wins over running, blocked over both). */
export function agentStates(spans: WorkSpan[]): Map<string, AgentState> {
  const out = new Map<string, AgentState>();
  const rank: Record<AgentState, number> = { idle: 0, running: 1, waiting: 2, blocked: 3 };
  for (const s of spans) {
    if (s.end !== null) continue;
    const cur = out.get(s.agent) ?? 'idle';
    if (rank[s.state] > rank[cur]) out.set(s.agent, s.state);
  }
  return out;
}

export interface Lane {
  key: string;
  label: string;
  state: AgentState;
}

/** Lanes by agent (or by department): every agent that appears in the messages or spans, roster order. */
export function lanesOf(messages: CommMessage[], spans: WorkSpan[], agents: CommAgent[], by: 'agents' | 'departments'): Lane[] {
  const used = new Set<string>();
  for (const m of messages) {
    for (const p of [m.from, m.to]) if (p && p !== 'human' && p !== 'deir') used.add(p);
  }
  for (const s of spans) used.add(s.agent);
  const states = agentStates(spans);
  const order = new Map(agents.map((a) => [a.key, a.order]));
  const byKey = new Map(agents.map((a) => [a.key, a]));
  const keys = [...used].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b));
  if (by === 'agents') return keys.map((k) => ({ key: k, label: byKey.get(k)?.name ?? k, state: states.get(k) ?? 'idle' }));
  const depts: Lane[] = [];
  const rank: Record<AgentState, number> = { idle: 0, running: 1, waiting: 2, blocked: 3 };
  for (const k of keys) {
    const a = byKey.get(k);
    const dk = a ? `dept:${a.department}` : `dept:${k}`;
    const label = a ? (a.department_name_ar ? departmentName({ name: a.department_name, name_ar: a.department_name_ar }) : a.department_name) : k;
    const st = states.get(k) ?? 'idle';
    const cur = depts.find((d) => d.key === dk);
    if (!cur) depts.push({ key: dk, label, state: st });
    else if (rank[st] > rank[cur.state]) cur.state = st;
  }
  return depts;
}

/** The lane a party sits in (null for the human, Deir, or an agent with no lane). */
export function laneOf(party: string | null, agents: Map<string, CommAgent>, by: 'agents' | 'departments'): string | null {
  if (!party || party === 'human' || party === 'deir') return null;
  if (by === 'agents') return party;
  const a = agents.get(party);
  return a ? `dept:${a.department}` : `dept:${party}`;
}

/** Messages per bucket over a window, for the pulse. */
export function pulseBuckets(messages: CommMessage[], start: number, end: number, n = 60): { t: number; count: number; gold: boolean; red: boolean }[] {
  const size = Math.max(1, (end - start) / n);
  const out = Array.from({ length: n }, (_, i) => ({ t: start + i * size, count: 0, gold: false, red: false }));
  for (const m of messages) {
    const i = Math.floor((Date.parse(m.at) - start) / size);
    const b = out[Math.min(n - 1, Math.max(0, i))];
    if (!b || Date.parse(m.at) < start || Date.parse(m.at) > end) continue;
    b.count++;
    if (m.kind === 'block') b.red = true;
    if (m.needs_you || m.kind === 'approval' || (m.kind === 'question' && m.to === 'human')) b.gold = true;
  }
  return out;
}

/** The message just before this one in its thread that was sent to its sender (its input). */
export function inputOf(m: CommMessage, all: CommMessage[]): CommMessage | undefined {
  const before = all.filter((x) => x.thread === m.thread && x.at <= m.at && x.id !== m.id && x.to === m.from);
  return before[before.length - 1];
}
