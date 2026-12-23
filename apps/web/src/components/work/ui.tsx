// Small shared pieces of the M2 screens: money and labels, stat tiles, the organization cartouche,
// agent avatars, loading/error/empty states, meters, segmented choices, and live reloads.
import { AlertTriangle, Inbox, Loader2, RefreshCw } from 'lucide-react';
import { Children, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useEvents } from '../../hooks/useEvents';
import { cn } from '../../lib/cn';
import type { DeirStreamEvent } from '../../lib/events';
import { Button } from '../ui/button';
import type { Approval, BudgetPolicy } from './api';
import { t, intlLocale } from '../../lib/i18n';
import { roleLabel } from '../../lib/labels';

/** "$318.60". */
export function usd(n: number | null | undefined): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "$400" or "$12.50" for limits (no cents when whole). */
export function usdShort(n: number | null | undefined): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return Number.isInteger(v) ? `$${v.toLocaleString('en-US')}` : usd(v);
}

/** "Unlimited", or "$400 a month · $25 daily cap". */
export function budgetLabel(p: BudgetPolicy | null | undefined): string {
  if (!p || p.mode !== 'limited' || p.monthly_usd === undefined) return t('Unlimited');
  const month = t('{amount} a month', { amount: usdShort(p.monthly_usd) });
  return p.daily_usd !== undefined ? `${month} · ${t('{amount} daily cap', { amount: usdShort(p.daily_usd) })}` : month;
}

const STAGE_LABELS: Record<string, string> = {
  brief: 'Brief',
  research: 'Research',
  spec: 'Spec',
  design: 'Design',
  'design-review': 'Design review',
  plan: 'Plan',
  build: 'Build',
  review: 'Review',
  qa: 'QA',
  security: 'Security',
  docs: 'Docs',
  dod: 'Definition of Done',
  merge: 'Your merge',
  done: 'Done',
  merged: 'Done',
};

export function stageLabel(stage: string): string {
  const known = STAGE_LABELS[stage];
  if (known) return t(known);
  return stage.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export { roleLabel };

export function laneLabel(lane: string): string {
  return t('{lane} lane', { lane: t(`${lane.charAt(0).toUpperCase()}${lane.slice(1)}`) });
}

/** "Gate G1 · Spec", "Skill swap", "Budget raise", ... */
export function approvalKindLabel(a: { kind: Approval['kind'] | string }): string {
  switch (a.kind) {
    case 'G1':
      return t('Gate G1 · Spec');
    case 'G2':
      return t('Gate G2 · Plan');
    case 'GD':
      return t('Gate GD · Design');
    case 'skill':
      return t('Skill swap');
    case 'budget':
      return t('Budget raise');
    case 'stack':
      return t('Stack');
    case 'release':
      return t('Release');
    case 'marketing':
      return t('Marketing');
    default:
      return t('Decision');
  }
}

/** Who asked: an agent role or "deir" or a human source, made readable. */
export function requesterLabel(by: string): string {
  if (!by) return 'Deir';
  if (by === 'deir') return 'Deir';
  if (by.startsWith('human:')) return t('You');
  return roleLabel(by);
}

/** "Northwind / willow-studio-web" or "willow-studio-web (standalone)". */
export function whereLabel(orgName: string | null | undefined, project: string): string {
  return orgName ? `${orgName} / ${project}` : t('{project} (standalone)', { project });
}

type Tone = 'neutral' | 'waiting' | 'live' | 'done' | 'danger' | 'action';
const DOT: Record<Tone, string> = {
  neutral: 'bg-faint',
  waiting: 'bg-gold',
  live: 'bg-faience',
  done: 'bg-malachite',
  danger: 'bg-ochre',
  action: 'bg-lapis',
};
const VALUE: Record<Tone, string> = {
  neutral: 'text-ink',
  waiting: 'text-gold-ink',
  live: 'text-faience',
  done: 'text-malachite',
  danger: 'text-ochre',
  action: 'text-lapis-ink',
};

/** A stat tile as in the Home mockup: small caps label with a dot, a big Marcellus number, a note. */
export function StatTile({ label, value, note, tone = 'neutral', to, dot = true }: { label: string; value: ReactNode; note?: ReactNode; tone?: Tone; to?: string; dot?: boolean }) {
  const body = (
    <>
      <span className="flex items-center gap-[7px] text-xs font-semibold uppercase tracking-[0.05em] text-muted">
        {dot && tone !== 'neutral' ? <span aria-hidden="true" className={cn('size-[9px] flex-none rounded-full', DOT[tone])} /> : null}
        {label}
      </span>
      <span className={cn('font-display text-[32px] leading-[38px]', VALUE[tone])}>{value}</span>
      {note ? <span className="text-[13px] leading-[18px] text-muted">{note}</span> : null}
    </>
  );
  const cls = 'flex min-w-0 flex-col gap-1.5 rounded-card border border-line bg-surface px-[18px] py-4 text-ink no-underline shadow-card';
  return to ? (
    <Link to={to} className={cn(cls, 'hover:border-line-strong hover:text-ink')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** The grid the stat tiles sit in: balanced rows, never one lonely tile. */
const STAT_COLS: Record<number, string> = {
  3: 'grid-cols-1 sm:grid-cols-3',
  4: 'grid-cols-2 xl:grid-cols-4',
  5: 'grid-cols-2 md:grid-cols-3 xl:grid-cols-5',
  6: 'grid-cols-2 md:grid-cols-3 2xl:grid-cols-6',
};

export function StatGrid({ children, label }: { children: ReactNode; label: string }) {
  // Columns that divide the number of tiles, so no tile is left alone on a row (6 -> 2, 3, 6 across).
  const cols = STAT_COLS[Children.count(children)] ?? 'grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))]';
  return (
    <section aria-label={label} className={cn('grid gap-4', cols)}>
      {children}
    </section>
  );
}

/** An organization's name in its cartouche (double gold border), as on Home and Organization. */
export function OrgCartouche({ name, level = 3, size = 'md' }: { name: string; level?: 1 | 2 | 3; size?: 'md' | 'lg' }) {
  const H = `h${level}` as 'h1' | 'h2' | 'h3';
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <span className={cn('inline-flex min-w-0 items-center rounded-full border-4 border-double border-gold-ink px-4', size === 'lg' ? 'min-h-[52px]' : 'min-h-10')}>
        <H className={cn('m-0 truncate font-display font-normal', size === 'lg' ? 'text-[30px] leading-9' : 'text-xl leading-[26px]')}>{name}</H>
      </span>
      <span aria-hidden="true" className={cn('w-0.5 flex-none rounded-[1px] bg-gold-ink', size === 'lg' ? 'h-10' : 'h-[30px]')} />
    </span>
  );
}

/** An agent's initial in a circle; a faience ring when the agent holds work now. */
export function AgentAvatar({ name, live, size = 34, muted }: { name: string; live?: boolean; size?: number; muted?: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.44) }}
      className={cn(
        'flex flex-none items-center justify-center rounded-full border-[1.5px] bg-band font-display',
        live ? 'border-faience' : 'border-line-strong',
        muted && 'opacity-55',
      )}
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

/** A loading line for a screen or a card. */
export function LoadingState({ label }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted">
      <Loader2 size={16} aria-hidden="true" className="animate-spin" />
      {label ?? t('Loading')}…
    </div>
  );
}

/** An error with a retry button. */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-card border border-transparent bg-ochre-bg px-4 py-3 text-sm text-ochre">
      <AlertTriangle size={16} aria-hidden="true" className="flex-none" />
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry ? (
        <Button size="sm" onClick={onRetry}>
          <RefreshCw size={14} aria-hidden="true" />
          {t('Try again')}
        </Button>
      ) : null}
    </div>
  );
}

/** Nothing to show yet, with an optional action. */
export function EmptyState({ title, children, action, icon }: { title: string; children?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
      <span aria-hidden="true" className="mb-1 text-gold-ink">
        {icon ?? <Inbox size={28} />}
      </span>
      <p className="m-0 font-display text-lg text-ink">{title}</p>
      {children ? <p className="m-0 max-w-[52ch] text-[13px] text-muted">{children}</p> : null}
      {action ? <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** A thin bar: spend against a limit. Gold past 80%, ochre at the stop. */
export function Meter({ value, max, label }: { value: number; max: number | null; label: string }) {
  const pct = max && max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const tone = !max ? 'bg-faint' : pct >= 100 ? 'bg-ochre' : pct >= 80 ? 'bg-gold' : 'bg-malachite';
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max ?? 0}
      aria-valuenow={value}
      className="block h-1.5 w-full overflow-hidden rounded-full bg-band"
    >
      <span className={cn('block h-full rounded-full', tone)} style={{ width: `${max ? Math.max(pct, value > 0 ? 2 : 0) : 0}%` }} />
    </span>
  );
}

/**
 * Reload when live events arrive (at most every `ms`), optionally only for some events. Returns the
 * stream status for a "live" badge.
 */
export function useLiveReload(reload: () => void, filter?: (e: DeirStreamEvent) => boolean, ms = 1200) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEvent = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      reload();
    }, ms);
  }, [reload, ms]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return useEvents(onEvent, filter).status;
}

/** "Live" with a pulsing dot when the stream is open. */
export function LiveBadge({ status }: { status: string }) {
  const open = status === 'open';
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-muted">
      <span aria-hidden="true" className={cn('size-2 rounded-full', open ? 'live-dot bg-faience' : 'bg-faint')} />
      {open ? t('live') : t('connecting')}
    </span>
  );
}

/** A small caps column label row. */
export function ColLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('text-xs font-semibold uppercase tracking-[0.05em] text-muted', className)}>{children}</span>;
}

/** A short hash: "7c1e…9b04". */
export function shortHash(h: string | undefined): string {
  if (!h) return '';
  return h.length > 10 ? `${h.slice(0, 4)}…${h.slice(-4)}` : h;
}

/** HH:MM in the reader's locale. */
export function clock(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '' : new Date(t).toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
}
