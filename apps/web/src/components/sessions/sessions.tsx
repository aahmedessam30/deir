// Sessions in the Office (mockup: the "Deir office: sessions" artifact). A row of tabs over the floor, one per
// open Claude Code session: picking one follows that session (the others keep running, drawn faded; the
// tab is a view filter). The sessions board lists every session with its status, PR, preview link, cost
// and time, the heavy lock (who holds it, since when, who waits), finished sessions with their cleanup, and
// this machine's session rules. Coding sessions run in parallel without a limit; only the heavy step (full
// tests, a build, Docker) runs one session at a time, under the heavy lock.
import { ChevronDown, ExternalLink, Hourglass, LayoutList, Lock, Search, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { relativeTime } from '../../lib/format';
import { currentLocale, formatNumber, intlLocale, t, tp } from '../../lib/i18n';
import { Badge, CountBubble } from '../ui/badge';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/dialog';
import { heavyWhat } from '../../lib/event-words';
import { useNow } from '../../hooks/useNow';
import { projectBase } from '../work/api';
import { toast } from '../../lib/toast';
import { useAuth } from '../../auth/AuthProvider';
import { PhoneNote } from '../PhoneNote';
import { ServerCopyNote } from '../work/ServerCopyNote';
import { sessionName, withFallbackSuffixes } from '../../lib/session-name';
import { filterTabs, fitCount, orderTabs, splitTabs } from './tab-fit';

export type CardStatus = 'working' | 'waiting' | 'review' | 'idle' | 'ended';

export interface SessionCard {
  id: string;
  /** The session's name in Claude Code (its title), when it has one. */
  name?: string;
  kind: 'horus' | 'work' | 'direct';
  role: string;
  feature?: string;
  title: string;
  lane?: string;
  stage?: string;
  branch?: string;
  worktree?: string;
  cwd: string;
  started_at: string;
  last_at: string;
  ended_at?: string;
  status: CardStatus;
  live: boolean;
  pr?: { number: number; state: 'OPEN' | 'MERGED' | 'CLOSED'; url: string; draft: boolean } | null;
  preview?: string;
  cost: { usd: number; input_tokens: number; output_tokens: number };
  minutes: number;
  members: string[];
  /** The sub-agent roles running in it now. */
  running?: string[];
  needs: number;
  cleanup: 'none' | 'ready' | 'dirty' | 'done';
  heavy?: 'holds' | 'waits';
  /** Set here: tells apart sessions whose fallback names would be the same (lib/session-name). */
  dup?: string;
}

export interface HeavyRecord {
  label: string;
  session?: string;
  feature?: string;
  branch?: string;
  sha?: string;
  by?: 'agent' | 'human';
  command: string;
  since: string;
  stale?: string;
  kind?: HeavyKind;
}

/** One linked laptop's heavy lock, as it last sent it (no command): each laptop has its own. */
export interface SyncedLock {
  person: string;
  holder: { label: string; session: string | null; since: string } | null;
  waiting: number;
  reported_at: string;
  /** The laptop has not said so again since: it may be off. */
  last_known: boolean;
}

export interface SessionSettings {
  cleanup: 'button' | 'auto';
  connector: boolean;
}

export interface SessionBoardData {
  cards: SessionCard[];
  finished: SessionCard[];
  heavy: { holder: HeavyRecord | null; waiting: HeavyRecord[] };
  /** Null for a synced project on a server: the laptop's machine and session rules stay there. */
  machine: { total_gb: number; free_gb: number } | null;
  settings: SessionSettings | null;
  cleaned: { feature: string; message: string }[];
  canManage: boolean;
  /** The session settings are the workspace owner's (POST /api/preferences). */
  canChangeSettings: boolean;
  /** A synced project on a server: the board shows what the laptops sent, read only. */
  synced?: boolean;
  /** Synced: the linked laptops' heavy locks, those in use first. */
  locks?: SyncedLock[];
  /** Synced: the server has its own clone too, which is not what is shown. */
  server_copy?: boolean;
}

/** The project's sessions board, reloaded every 30 seconds and when `reload` is called (on events). */
export function useSessionBoard(org: string | null, project: string | null) {
  const [data, setData] = useState<SessionBoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = project ? `${org ?? ''}::${project}` : '';
  const keyRef = useRef(key);
  keyRef.current = key;
  const reload = useCallback(async () => {
    if (!project) return;
    const asked = `${org ?? ''}::${project}`;
    try {
      const b = await api<SessionBoardData>(`${projectBase(org, project)}/sessions`);
      if (keyRef.current === asked) {
        const all = withFallbackSuffixes([...b.cards, ...b.finished]);
        setData({ ...b, cards: all.slice(0, b.cards.length), finished: all.slice(b.cards.length) });
        setError(null);
      }
    } catch (e) {
      if (keyRef.current === asked) setError(errorMessage(e));
    }
  }, [org, project]);
  useEffect(() => {
    setData(null);
    if (!project) return;
    void reload();
    const id = window.setInterval(() => void reload(), 30_000);
    return () => window.clearInterval(id);
  }, [key, reload, project]);
  return { data, error, reload };
}

// ---------- markers: a shape and a colour per session, so colour is never the only cue ----------
// The colours are for the shapes only; labels stay in the text colour, which reads in light and dark.

const MARKS: { shape: string; color: string }[] = [
  { shape: 'circle', color: '#7148B8' },
  { shape: 'square', color: '#1F6F9E' },
  { shape: 'diamond', color: '#B4561C' },
  { shape: 'hex', color: '#4F7A1F' },
  { shape: 'star', color: '#A83E78' },
  { shape: 'triangle', color: '#55606F' },
];
const CLIP: Record<string, string | undefined> = {
  circle: undefined,
  square: undefined,
  diamond: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
  hex: 'polygon(25% 3%, 75% 3%, 100% 50%, 75% 97%, 25% 97%, 0 50%)',
  star: 'polygon(50% 0, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)',
  triangle: 'polygon(50% 0, 100% 92%, 0 92%)',
};
export const markOf = (i: number) => MARKS[i % MARKS.length]!;

export function Marker({ index, className }: { index: number; className?: string }) {
  const m = markOf(index);
  const style: CSSProperties = { background: m.color, clipPath: CLIP[m.shape], borderRadius: m.shape === 'circle' ? '50%' : m.shape === 'square' ? 2 : 0 };
  return <i aria-hidden="true" className={cn('inline-block size-[11px] shrink-0', className)} style={style} />;
}

/** A session's label everywhere it shows: its name in Claude Code, else its feature, else "<folder> · <start time>". */
export function sessionLabel(c: Pick<SessionCard, 'id' | 'name' | 'feature' | 'cwd' | 'started_at' | 'dup'>): string {
  return sessionName(c);
}

/** What a session works on, under its name: its feature's title, else what kind of session it is. */
export function sessionWhat(c: Pick<SessionCard, 'kind' | 'feature' | 'title'>): string {
  return c.feature ? c.title : t(KIND_TEXT[c.kind]);
}

/** A session's status in a few words (a session waiting for the heavy lock is held up). */
export function sessionStatus(c: Pick<SessionCard, 'status' | 'heavy'>): string {
  return c.heavy === 'waits' && c.status !== 'ended' ? t('Held up: waits for the heavy lock') : t(STATUS_TEXT[c.status]);
}

const STATUS_TEXT: Record<CardStatus, string> = { working: 'Working', waiting: 'Waits on you', review: 'Ready for review', idle: 'Idle', ended: 'Finished' };
const STATUS_TONE: Record<CardStatus, 'live' | 'waiting' | 'done' | 'neutral'> = { working: 'live', waiting: 'waiting', review: 'done', idle: 'neutral', ended: 'neutral' };
const KIND_TEXT: Record<SessionCard['kind'], string> = { horus: 'Main session', work: 'Work session', direct: 'Direct session' };

export function formatUsd(n: number): string {
  return new Intl.NumberFormat(intlLocale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 0.01 ? 4 : 2, numberingSystem: 'latn' }).format(n);
}

export function formatMinutes(m: number): string {
  if (m < 60) return tp(m, '{n} min', '{n} min', { n: formatNumber(m) });
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? t('{h} h {m} min', { h: formatNumber(h), m: formatNumber(r) }) : t('{h} h', { h: formatNumber(h) });
}

// ---------- the tab row over the floor ----------

export function SessionTabs({
  cards,
  selected,
  onSelect,
  onOpenBoard,
  heavy,
}: {
  cards: SessionCard[];
  selected: string;
  onSelect: (id: string) => void;
  onOpenBoard: () => void;
  heavy: SessionBoardData['heavy'] | null;
}) {
  // Markers keep each session's place in the board's order (the heavy lock and the floor use the same).
  const markIndex = new Map(cards.map((c, i) => [c.id, i]));
  const ordered = orderTabs(cards);
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(ordered.length);
  const sig = ordered.map((c) => `${c.id}:${sessionLabel(c)}:${c.status}:${c.heavy ?? ''}:${c.needs}`).join('|') + currentLocale();
  // Measure every tab off screen, then keep as many as fit on one row (again on every resize).
  const measure = useCallback(() => {
    const row = rowRef.current;
    const m = measureRef.current;
    if (!row || !m) return;
    const width = (k: string) => (m.querySelector<HTMLElement>(`[data-measure="${k}"]`)?.offsetWidth ?? 0);
    const gap = 4;
    const available = row.clientWidth - width('all') - gap;
    setFit(fitCount(ordered.map((c) => width(c.id)), available, width('more'), gap));
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(row);
    return () => ro.disconnect();
  }, [measure]);
  const { shown, rest } = splitTabs(ordered.map((c) => c.id), fit, selected);
  const byId = new Map(cards.map((c) => [c.id, c]));

  const tabBody = (c: SessionCard) => (
    <>
      <Marker index={markIndex.get(c.id) ?? 0} />
      <span className="flex min-w-0 flex-col items-start leading-tight">
        <span className="max-w-[120px] truncate text-xs font-semibold text-ink"><bdi>{sessionLabel(c)}</bdi></span>
        <span className="max-w-[120px] truncate text-xs font-normal text-muted">{sessionStatus(c)}</span>
      </span>
      {c.live ? <span aria-hidden="true" className="live-dot size-2 shrink-0 rounded-full bg-faience" /> : null}
      {c.needs ? <CountBubble count={c.needs} className="ms-0" /> : null}
    </>
  );
  const tabClass = (on: boolean) =>
    cn(
      'relative inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-t-[10px] border border-b-0 border-transparent bg-transparent px-2.5 text-[13px] text-ink-2 hover:bg-band',
      on && 'border-line bg-bg font-semibold text-ink',
    );
  const allBody = (
    <>
      <span>{t('All sessions')}</span>
      <span className="text-xs font-normal text-muted">{formatNumber(cards.length)}</span>
    </>
  );
  return (
    <div>
      <div className="flex items-end gap-2 border-b border-line">
        <div ref={rowRef} className="relative flex min-w-0 flex-1 items-end gap-1">
          {/* off-screen copies, only to measure each tab's width */}
          <div ref={measureRef} aria-hidden="true" className="pointer-events-none invisible absolute start-0 top-0 flex gap-1" style={{ width: 'max-content' }}>
            <span data-measure="all" className={tabClass(true)}>{allBody}</span>
            {ordered.map((c) => (
              <span key={c.id} data-measure={c.id} className={tabClass(true)}>{tabBody(c)}</span>
            ))}
            <span data-measure="more" className={tabClass(false)}>{t('+{n} more', { n: formatNumber(99) })}<ChevronDown className="size-4" /></span>
          </div>
          <div role="tablist" aria-label={t('Sessions')} className="flex min-w-0 items-end gap-1 overflow-hidden">
            <button type="button" role="tab" aria-selected={selected === 'all'} onClick={() => onSelect('all')} className={tabClass(selected === 'all')}>
              {allBody}
            </button>
            {shown.map((id) => {
              const c = byId.get(id)!;
              const label = t('{session}: {status}', { session: sessionLabel(c), status: sessionStatus(c) });
              return (
                <button key={id} type="button" role="tab" aria-selected={selected === id} aria-label={label} title={`${sessionLabel(c)} · ${sessionWhat(c)} · ${sessionStatus(c)}`} onClick={() => onSelect(id)} className={tabClass(selected === id)}>
                  {tabBody(c)}
                </button>
              );
            })}
          </div>
          {rest.length ? <MoreTabs cards={rest.map((id) => byId.get(id)!)} markIndex={markIndex} onSelect={onSelect} className={tabClass(false)} /> : null}
          {/* On a phone the note sits on its own line under the tabs (below), so the tab is not cut. */}
          {!cards.length ? <p className="m-0 hidden self-center px-1 py-2 text-[13px] text-muted sm:block">{t('No open sessions. Start one with "deir session start <feature>" or a plain claude in the project.')}</p> : null}
        </div>
        <Button size="sm" className="mb-1.5 shrink-0" onClick={onOpenBoard} aria-haspopup="dialog" aria-label={t('Sessions board')}>
          <LayoutList className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t('Sessions board')}</span>
          {heavy?.holder && !heavy.holder.stale ? (
            <span className="inline-flex items-center gap-1 text-xs text-gold-ink" title={t('Heavy lock: {who}', { who: heavy.holder.label })}>
              <Lock className="size-3.5" aria-hidden="true" />
              {heavy.waiting.length ? formatNumber(heavy.waiting.length) : null}
              <span className="sr-only">{tp(heavy.waiting.length, 'heavy lock held, {n} waits', 'heavy lock held, {n} wait')}</span>
            </span>
          ) : null}
        </Button>
      </div>
      {!cards.length ? <p className="m-0 px-1 py-2 text-[13px] text-muted sm:hidden">{t('No open sessions. Start one with "deir session start <feature>" or a plain claude in the project.')}</p> : null}
    </div>
  );
}

/** "+N more": the sessions that do not fit on the row, in a searchable list (arrows, Enter, Esc). */
function MoreTabs({ cards, markIndex, onSelect, className }: { cards: SessionCard[]; markIndex: Map<string, number>; onSelect: (id: string) => void; className: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = filterTabs(cards, query, (c) => `${sessionLabel(c)} ${sessionWhat(c)} ${sessionStatus(c)}`);
  const close = (focus: boolean) => {
    setOpen(false);
    setQuery('');
    setActive(0);
    if (focus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const pick = (c: SessionCard | undefined) => {
    if (!c) return;
    onSelect(c.id);
    close(true);
  };
  const keys = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(list.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(list[active]);
    }
  };
  const listId = 'more-sessions-list';
  // The list hangs from the row's start edge (the tab row is its positioned parent), so it stays on screen in
  // both directions and on a phone.
  return (
    <div className="shrink-0">
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        className={className}
      >
        {t('+{n} more', { n: formatNumber(cards.length) })}
        <ChevronDown className="size-4" aria-hidden="true" />
      </button>
      {open ? (
        <div ref={box} onKeyDown={keys} className="absolute start-0 top-full z-30 mt-1 flex w-[min(320px,100%)] min-w-[240px] flex-col gap-2 rounded-card border border-line bg-surface p-2 shadow-card">
          <label className="relative block">
            <span className="sr-only">{t('Find a session')}</span>
            <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <input
              ref={input}
              type="search"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={list[active] ? `more-${list[active]!.id}` : undefined}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              placeholder={t('Find a session')}
              autoComplete="off"
              className="h-9 w-full rounded-btn border border-line bg-bg ps-8 pe-2 text-[13px] text-ink outline-none focus:border-lapis"
            />
          </label>
          <ul id={listId} role="listbox" aria-label={t('More sessions')} className="m-0 flex max-h-[280px] list-none flex-col overflow-y-auto overscroll-contain p-0">
            {list.map((c, i) => (
              <li
                key={c.id}
                id={`more-${c.id}`}
                role="option"
                aria-selected={i === active}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(c)}
                className={cn('flex cursor-pointer items-center gap-2 rounded-btn px-2 py-1.5 text-[13px]', i === active && 'bg-band')}
              >
                <Marker index={markIndex.get(c.id) ?? 0} />
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  <span className="truncate font-semibold text-ink" title={sessionLabel(c)}><bdi>{sessionLabel(c)}</bdi></span>
                  <span className="truncate text-xs text-muted">{sessionStatus(c)}</span>
                </span>
                {c.live ? <span aria-hidden="true" className="live-dot size-2 shrink-0 rounded-full bg-faience" /> : null}
              </li>
            ))}
            {!list.length ? <li className="px-2 py-1.5 text-[13px] text-muted">{t('No session matches.')}</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ---------- the board ----------


/** This machine's memory, for information: sessions are not limited by it. */
function RamMeter({ m }: { m: NonNullable<SessionBoardData['machine']> }) {
  const used = m.total_gb ? Math.min(100, Math.max(0, ((m.total_gb - m.free_gb) / m.total_gb) * 100)) : 0;
  return (
    <section aria-labelledby="ram-head" className="flex flex-col gap-2 rounded-card border border-line bg-band p-3">
      <h3 id="ram-head" className="m-0 font-sans text-sm font-semibold">{t('This machine')}</h3>
      <div className="relative h-3 overflow-hidden rounded-full border border-line bg-surface" role="img" aria-label={t('{free} of {total} GB free', { free: formatNumber(m.free_gb), total: formatNumber(m.total_gb) })}>
        <i className="absolute inset-y-0 start-0 block bg-faience" style={{ width: `${used}%` }} />
      </div>
      <p className="m-0 text-[13px] text-ink-2">{t('{free} of {total} GB free.', { free: formatNumber(m.free_gb), total: formatNumber(m.total_gb) })}</p>
      <p className="m-0 text-xs text-muted">{t('For information only: sessions run side by side without a limit. Only the heavy step waits its turn.')}</p>
    </section>
  );
}

export type HeavyKind = 'gate' | 'tests' | 'build' | 'containers' | 'browser' | 'other';

/** "2nd in line" / "الثانية في الدور". */
export function placeInLine(n: number): string {
  if (currentLocale() === 'ar') {
    const fem = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة'];
    return t('{pos} in line', { pos: fem[n - 1] ?? `رقم ${formatNumber(n)}` });
  }
  const s = ['th', 'st', 'nd', 'rd'][(n % 100 >= 11 && n % 100 <= 13) || n % 10 > 3 ? 0 : n % 10] ?? 'th';
  return t('{pos} in line', { pos: `${n}${s}` });
}

/** The session a lock record belongs to: by its session id, else the feature's open work session. */
export function cardOfLock(cards: SessionCard[], r: HeavyRecord): number {
  const bySession = r.session ? cards.findIndex((c) => c.id === r.session) : -1;
  return bySession >= 0 ? bySession : r.feature ? cards.findIndex((c) => c.kind === 'work' && c.feature === r.feature) : -1;
}

/**
 * The lock card, on top of the sessions board and of the Office floor: the session that holds the heavy lock,
 * what it runs and for how long, and the sessions waiting, in order. A Release button for a stuck lock (a
 * session that stops frees it by itself after two minutes).
 */
export function LockCard({
  heavy, cards, canManage, org, project, onChanged, className,
}: {
  heavy: SessionBoardData['heavy'];
  cards: SessionCard[];
  canManage: boolean;
  org: string | null;
  project: string;
  onChanged: () => void;
  className?: string;
}) {
  const now = useNow();
  const { phone } = useAuth();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const h = heavy.holder;
  const held = !!h && !h.stale;
  const who = (r: HeavyRecord) => {
    const i = cardOfLock(cards, r);
    return { i, name: i >= 0 ? sessionLabel(cards[i]!) : r.label };
  };
  const release = async () => {
    setBusy(true);
    try {
      await api(`${projectBase(org, project)}/heavy/release`, { method: 'POST' });
      toast({ kind: 'success', text: t('The heavy lock is free.') });
      onChanged();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  const holder = h ? who(h) : null;
  return (
    <section
      aria-labelledby="lock-head"
      className={cn('flex flex-col gap-2 rounded-card border p-3', held ? 'border-gold bg-surface' : 'border-line bg-surface', className)}
      style={held && holder && holder.i >= 0 ? { borderInlineStartWidth: 4, borderInlineStartColor: markOf(holder.i).color } : undefined}
    >
      <h3 id="lock-head" className="m-0 flex items-center gap-2 font-sans text-sm font-semibold">
        <Lock className="size-4" aria-hidden="true" />
        {t('Heavy lock')}
        <span className={cn('ms-auto rounded-full px-2 py-0.5 text-xs font-semibold', held ? 'bg-gold/15 text-gold-ink' : 'bg-band text-muted')}>
          {held ? t('in use') : h ? t('frees itself') : t('free')}
        </span>
      </h3>
      {h && holder ? (
        <div className="flex flex-col gap-1 text-[13px]">
          <p className="m-0 flex flex-wrap items-center gap-x-1.5">
            {holder.i >= 0 ? <Marker index={holder.i} /> : null}
            <span className="font-mono text-xs font-semibold text-ink"><bdi>{holder.name}</bdi></span>
            <span>{t('runs {what}, for {time}.', { what: heavyWhat(h.kind ?? 'other'), time: formatMinutes(Math.max(0, Math.round((now - Date.parse(h.since)) / 60_000))) })}</span>
          </p>
          <p className="m-0 text-muted">
            <code dir="ltr" className="font-mono text-xs">{h.command}</code>
            {h.sha ? <span> · {t('commit {sha}', { sha: h.sha })}</span> : null}
          </p>
          {h.stale ? <p className="m-0 text-ochre">{t('Its session stopped ({why}), so the next session to run a heavy step takes it over.', { why: t(h.stale.startsWith('no heartbeat') ? 'no sign of life for a while' : 'its process ended') })}</p> : null}
          {canManage && !phone ? (
            <div>
              <Button size="sm" disabled={busy} onClick={() => setConfirm(true)}>{t('Release')}</Button>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('No heavy step is running. The next one starts right away.')}</p>
      )}
      {heavy.waiting.length ? (
        <ol data-scrollbox="" tabIndex={0} className="relative m-0 flex max-h-[180px] list-none flex-col gap-1 overflow-y-auto overscroll-contain p-0 text-[13px]" aria-label={tp(heavy.waiting.length, '{n} session waits its turn', '{n} sessions wait their turn')}>
          {heavy.waiting.map((w, n) => {
            const x = who(w);
            return (
              <li key={`${w.label}-${w.since}-${n}`} className="flex flex-wrap items-center gap-x-1.5 rounded-btn border border-dashed border-line-strong px-2 py-1.5 opacity-80">
                <Hourglass className="size-3.5 text-muted" aria-hidden="true" />
                <span className="font-semibold">{placeInLine(n + 1)}:</span>
                {x.i >= 0 ? <Marker index={x.i} /> : null}
                <span className="font-mono text-xs"><bdi>{x.name}</bdi></span>
                <span className="text-muted">{t('waits to run {what}', { what: heavyWhat(w.kind ?? 'other') })}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
      <p className="m-0 text-xs text-muted">
        {t('Coding, lint and single test files run in every session at once. The full test suite, a build and Docker run one session at a time; a session that stops releases the lock by itself.')}
      </p>
      <ConfirmDialog
        open={confirm}
        title={t('Release the heavy lock of {who}?', { who: holder?.name ?? '' })}
        confirmLabel={t('Release')}
        busy={busy}
        onConfirm={() => void release()}
        onClose={() => setConfirm(false)}
      >
        <p className="m-0">{t('If its run is still going, it keeps running without the lock, and the next heavy step may start beside it. A session that stopped frees the lock by itself after two minutes.')}</p>
      </ConfirmDialog>
    </section>
  );
}

/** The label a laptop sends when a lock belongs to no feature. */
function lockLabel(label: string): string {
  return label === 'repo lock' ? t("the repo's own lock") : label === 'session' ? t('a session') : label === 'terminal' ? t('a terminal') : label;
}

/** The linked laptops' heavy locks, read only: a lock is released on its laptop. One "free" card when none is in use. */
export function SyncedLocks({ locks, cards }: { locks: SyncedLock[]; cards: SessionCard[] }) {
  const busy = locks.filter((l) => l.holder || l.waiting);
  return (busy.length ? busy : locks.slice(0, 1)).map((l, i) => <SyncedLockCard key={`${l.person}-${i}`} lock={l} cards={cards} />);
}

function SyncedLockCard({ lock, cards }: { lock: SyncedLock; cards: SessionCard[] }) {
  const now = useNow();
  const id = useId();
  const h = lock.holder;
  const busy = !!h || lock.waiting > 0;
  const live = !!h && !lock.last_known;
  const at = h?.session ? cards.findIndex((c) => c.id === h.session) : -1;
  return (
    <section
      aria-labelledby={id}
      className={cn('flex flex-col gap-2 rounded-card border bg-surface p-3', live ? 'border-gold' : 'border-line')}
      style={live && at >= 0 ? { borderInlineStartWidth: 4, borderInlineStartColor: markOf(at).color } : undefined}
    >
      <h3 id={id} className="m-0 flex items-center gap-2 font-sans text-sm font-semibold">
        <Lock className="size-4" aria-hidden="true" />
        {t('Heavy lock')}
        <span className={cn('ms-auto rounded-full px-2 py-0.5 text-xs font-semibold', live ? 'bg-gold/15 text-gold-ink' : 'bg-band text-muted')}>
          {lock.last_known ? t('last known') : h ? t('in use') : t('free')}
        </span>
      </h3>
      {h ? (
        <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-[13px]">
          {at >= 0 ? <Marker index={at} /> : null}
          <span className="font-mono text-xs font-semibold text-ink"><bdi>{at >= 0 ? sessionLabel(cards[at]!) : lockLabel(h.label)}</bdi></span>
          <span>{t('has held it for {time}.', { time: formatMinutes(Math.max(0, Math.round((now - Date.parse(h.since)) / 60_000))) })}</span>
        </p>
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('No heavy step is running on the linked laptops.')}</p>
      )}
      {lock.waiting ? (
        <p className="m-0 flex items-center gap-1.5 text-[13px]">
          <Hourglass className="size-3.5 text-muted" aria-hidden="true" />
          {tp(lock.waiting, '{n} session waits its turn', '{n} sessions wait their turn')}
        </p>
      ) : null}
      {lock.last_known ? <p className="m-0 text-[13px] text-ochre">{t('The laptop last sent this {time}; it may be off.', { time: relativeTime(lock.reported_at) })}</p> : null}
      <p className="m-0 text-xs text-muted">
        {busy ? t("On {person}'s laptop. Read only here: a lock is released on the laptop.", { person: lock.person }) : t('Read only here: a lock is released on the laptop.')}
      </p>
    </section>
  );
}

function CardView({ c, index, canManage, onCleanup, onFollow, busy, nameOf, synced }: { c: SessionCard; index: number | null; canManage: boolean; onCleanup?: () => void; onFollow?: () => void; busy?: boolean; nameOf?: (role: string) => string; /** From a laptop: its PR and preview are not known here. */ synced?: boolean }) {
  // The agents it brought in: its sub-agents and handoffs, not the role the session itself runs as.
  const agents = c.members.filter((r) => r !== c.role && r !== 'deir' && !r.startsWith('human'));
  const color = index === null ? 'var(--color-line-strong)' : markOf(index).color;
  return (
    <article className={cn('rounded-card border border-line bg-surface p-3', c.status === 'waiting' && 'ring-1 ring-gold ring-inset', c.status === 'ended' && 'opacity-80')} style={{ borderInlineStartWidth: 4, borderInlineStartColor: color }}>
      <h4 className="m-0 mb-1.5 flex flex-wrap items-center gap-2 font-sans text-sm font-semibold">
        {index !== null ? <Marker index={index} /> : null}
        <span className="min-w-0 truncate text-ink" title={sessionLabel(c)}><bdi>{sessionLabel(c)}</bdi></span>
        <span className="min-w-0 flex-1 truncate text-xs font-normal text-muted">{sessionWhat(c)}</span>
        <Badge tone={STATUS_TONE[c.status]} dot={c.status === 'working'}>{t(STATUS_TEXT[c.status])}</Badge>
      </h4>
      {c.heavy ? (
        <p className={cn('m-0 mb-1.5 inline-flex items-center gap-1 text-[13px] font-semibold', c.heavy === 'holds' ? 'text-gold-ink' : 'text-muted')}>
          {c.heavy === 'holds' ? <Lock className="size-3.5" aria-hidden="true" /> : <Hourglass className="size-3.5" aria-hidden="true" />}
          {c.heavy === 'holds' ? t('Runs its heavy step now') : t('Waits for the heavy lock')}
        </p>
      ) : c.status === 'working' ? (
        <p className="m-0 mb-1.5 text-[13px] text-muted">{t('Writing code: no lock needed.')}</p>
      ) : null}
      <dl className="m-0 grid grid-cols-[84px_minmax(0,1fr)] gap-x-2.5 gap-y-1 text-[13px]">
        <dt className="text-muted">{t('Kind')}</dt>
        <dd className="m-0">{t(KIND_TEXT[c.kind])}{c.lane ? ` · ${c.lane}` : ''}{c.stage ? ` · ${t('stage {stage}', { stage: c.stage })}` : ''}</dd>
        {c.branch ? (
          <>
            <dt className="text-muted">{t('Branch')}</dt>
            <dd className="m-0 truncate font-mono text-xs" title={c.worktree ?? c.cwd}>{c.branch}</dd>
          </>
        ) : null}
        {c.feature && !synced ? (
          <>
            <dt className="text-muted">{t('PR')}</dt>
            <dd className="m-0">
              {c.pr ? (
                <a href={c.pr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1">
                  {t('PR #{n}', { n: c.pr.number })} · {t(c.pr.state === 'MERGED' ? 'merged' : c.pr.state === 'CLOSED' ? 'closed' : c.pr.draft ? 'draft' : 'open')}
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              ) : c.pr === null ? (
                <span className="text-muted">{t('none yet')}</span>
              ) : (
                <span className="text-muted">{t('unknown (gh is not signed in)')}</span>
              )}
            </dd>
            <dt className="text-muted">{t('Preview')}</dt>
            <dd className="m-0 min-w-0">
              {c.preview ? (
                <a href={c.preview} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 truncate">
                  <span className="truncate">{c.preview.replace(/^https?:\/\//, '')}</span>
                  <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                </a>
              ) : (
                <span className="text-muted">{t('no link yet')}</span>
              )}
            </dd>
          </>
        ) : null}
        <dt className="text-muted">{t('Cost')}</dt>
        <dd className="m-0">
          {formatUsd(c.cost.usd)}
          <span className="text-muted"> · {t('{n} tokens', { n: formatNumber(c.cost.input_tokens + c.cost.output_tokens) })}</span>
        </dd>
        <dt className="text-muted">{t('Time')}</dt>
        <dd className="m-0">{formatMinutes(c.minutes)}</dd>
        <dt className="text-muted">{t('Agents used')}</dt>
        <dd className="m-0">{agents.length ? agents.map((r) => (nameOf ? nameOf(r) : roleText(r))).join(t(', ')) : t('None yet')}</dd>
      </dl>
      {c.needs ? <p className="m-0 mt-2 text-[13px] font-semibold text-gold-ink">{tp(c.needs, '{n} approval waits on you.', '{n} approvals wait on you.', { n: formatNumber(c.needs) })}</p> : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {onFollow ? <Button size="sm" onClick={onFollow}>{t('Follow on the floor')}</Button> : null}
        {c.status === 'ended' && c.cleanup === 'ready' && canManage && onCleanup ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={onCleanup}>{t('Clean up')}</Button>
        ) : null}
        {c.status === 'ended' && c.cleanup === 'dirty' ? <span className="text-[13px] text-ochre">{t('The worktree has uncommitted changes, so it stays. Commit or drop them first.')}</span> : null}
        {c.status === 'ended' && c.cleanup === 'done' ? <span className="text-[13px] text-muted">{t('Cleaned up: the worktree is gone, the branch stays.')}</span> : null}
      </div>
    </article>
  );
}

/** A click whose target is the dialog element itself landed on its backdrop: the drawer fills the dialog. */
export function isBackdropClick(target: unknown, dialog: unknown): boolean {
  return !!target && target === dialog;
}

/** "code-reviewer" -> "Code reviewer". */
function roleText(role: string): string {
  const s = role.replace(/[-_]+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : role;
}

export function SessionsBoard({
  open,
  onClose,
  data,
  error,
  org,
  project,
  onChanged,
  onFollow,
  nameOf,
}: {
  open: boolean;
  onClose: () => void;
  data: SessionBoardData | null;
  error: string | null;
  org: string | null;
  project: string;
  onChanged: () => void;
  onFollow: (id: string) => void;
  /** An agent's display name from its role (the floor's roster). */
  nameOf?: (role: string) => string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { phone } = useAuth();
  const [confirm, setConfirm] = useState<SessionCard | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const cleanup = async (c: SessionCard) => {
    if (!c.feature) return;
    setBusy(true);
    try {
      const r = await api<{ message: string }>(`${projectBase(org, project)}/sessions/${encodeURIComponent(c.feature)}/cleanup`, { method: 'POST' });
      toast({ kind: 'success', text: r.message });
      onChanged();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };
  const saveSettings = async (patch: Partial<SessionSettings>) => {
    try {
      await api('/api/preferences', { method: 'POST', body: { sessions: patch } });
      onChanged();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    }
  };

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-labelledby="board-head"
      // A click on the backdrop (outside the drawer) closes it; the dialog gives focus back to the opener.
      onClick={(e) => {
        if (isBackdropClick(e.target, e.currentTarget)) onClose();
      }}
      className="ms-auto me-0 my-0 h-dvh max-h-dvh w-[min(480px,100vw)] max-w-none rounded-none border-0 border-s border-line bg-surface p-0 text-ink shadow-card backdrop:bg-[rgba(15,17,21,0.35)]"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <h2 id="board-head" className="m-0 flex-1 font-display text-xl">
            {t('Sessions board')} <CountBubble count={data?.cards.length ?? 0} className="ms-1 align-middle" />
          </h2>
          <Button size="sm" onClick={onClose} aria-label={t('Close the sessions board')}>
            <X className="size-4" aria-hidden="true" />
            {t('Close')}
          </Button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto overscroll-contain px-4 pb-8 pt-3">
          {error ? <p role="alert" className="m-0 text-[13px] text-ochre">{error}</p> : null}
          {data?.cleaned.length ? <p role="status" className="m-0 text-[13px] text-malachite">{data.cleaned.map((c) => c.message).join(' ')}</p> : null}
          {!data && !error ? <p className="m-0 text-muted">{t('Loading the sessions…')}</p> : null}
          {data ? (
            <>
              {data.server_copy ? <ServerCopyNote /> : null}
              {data.synced ? <SyncedLocks locks={data.locks ?? []} cards={data.cards} /> : <LockCard heavy={data.heavy} cards={data.cards} canManage={data.canManage} org={org} project={project} onChanged={onChanged} />}
              {data.machine ? <RamMeter m={data.machine} /> : null}
              {data.synced ? (
                <p className="m-0 rounded-btn bg-band px-3 py-2 text-[13px]">{t('Synced from the linked laptops: read only here. Sessions start and are cleaned up on the laptop.')}</p>
              ) : (
                <p className="m-0 rounded-btn bg-band px-3 py-2 text-[13px]">
                  {t('To start a work session, run this in your terminal. It gets its own worktree and branch and starts at once:')}{' '}
                  <code dir="ltr" className="font-mono text-xs">deir session start &lt;feature&gt;</code>
                </p>
              )}
              {data.cards.map((c, i) => (
                <CardView key={c.id} c={c} index={i} canManage={data.canManage} onFollow={() => onFollow(c.id)} nameOf={nameOf} synced={data.synced} />
              ))}
              {!data.cards.length ? <p className="m-0 text-muted">{t('No open sessions right now.')}</p> : null}

              <section aria-labelledby="done-head" className="flex flex-col gap-2">
                <h3 id="done-head" className="m-0 mt-2 font-display text-base">{t('Finished')}</h3>
                <p className="m-0 text-xs text-muted">{t('A session ends when its PR is merged.')}</p>
                {data.finished.map((c) => (
                  <CardView key={c.id} c={c} index={null} canManage={data.canManage && !phone} busy={busy} onCleanup={() => setConfirm(c)} nameOf={nameOf} synced={data.synced} />
                ))}
                {!data.finished.length ? <p className="m-0 text-[13px] text-muted">{t('Nothing finished this week.')}</p> : null}
              </section>

              {data.settings ? (
              <section aria-labelledby="rules-head" className="flex flex-col gap-2.5 rounded-card border border-line p-3">
                <h3 id="rules-head" className="m-0 font-sans text-sm font-semibold">{t('Session rules on this machine')}</h3>
                <PhoneNote>{t('Change these, clean up sessions and release the lock from the computer.')}</PhoneNote>
                <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
                  <legend className="mb-1 p-0 text-[13px] font-semibold">{t('Cleanup after a merge')}</legend>
                  {(['button', 'auto'] as const).map((v) => (
                    <label key={v} className="flex cursor-pointer items-start gap-2 text-[13px]">
                      <input type="radio" name="cleanup" className="mt-0.5 size-4 accent-lapis" checked={data.settings?.cleanup === v} disabled={!data.canChangeSettings || phone} onChange={() => void saveSettings({ cleanup: v })} />
                      <span>
                        {v === 'button' ? t('With the Clean up button (default)') : t('Automatically')}
                        <small className="block text-xs text-muted">
                          {v === 'button' ? t('You press Clean up on a finished session.') : t('The office takes away the clean worktree of a merged PR by itself; one with uncommitted changes always stays.')}
                        </small>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <p className="m-0 text-[13px]">
                  <span className="font-semibold">{t('Deir connector (MCP):')}</span> {data.settings?.connector ? t('on') : t('off (default).')}{' '}
                  <span className="text-muted">{t('Other tools cannot reach your sessions through Deir. The connector itself comes in a later version.')}</span>
                </p>
              </section>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={!!confirm}
        title={t('Clean up {session}?', { session: confirm ? sessionLabel(confirm) : '' })}
        confirmLabel={t('Clean up')}
        busy={busy}
        onConfirm={() => confirm && void cleanup(confirm)}
        onClose={() => setConfirm(null)}
      >
        <ul className="m-0 ps-4">
          <li>{t('The worktree folder is taken away: {path}', { path: confirm?.worktree ?? '' })}</li>
          <li>{t('The branch {branch} and its commits stay.', { branch: confirm?.branch ?? '' })}</li>
          <li>{t('Git refuses if the folder has uncommitted changes, and nothing is lost.')}</li>
        </ul>
      </ConfirmDialog>
    </dialog>
  );
}
