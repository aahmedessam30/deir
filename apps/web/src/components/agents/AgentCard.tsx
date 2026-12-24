// One agent's card, the same on the project page and the organization page: the role's icon in its
// department's office colour, the name, the role, the model as a coloured badge, and a small status dot
// (working now, waiting on you, idle). Off agents are dimmed. Horus gets the larger lead card, and a
// department's cards sit in a grid whose rows come out even.
import {
  BookOpen, Bot, ChartColumn, ClipboardList, Cloud, Crown, DraftingCompass, Eye, Feather, FileText, FlaskConical, Megaphone, Monitor, Newspaper,
  Palette, PenLine, Search, Server, Share2, ShieldCheck, Smartphone, Sparkles, UserPlus, Wallet, type LucideIcon,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { DEPARTMENT_PALETTE, DEPARTMENT_STYLES, OWNER_STYLE, ROTATION } from '../../office/floor-config';
import { useTheme } from '../../hooks/useTheme';
import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';
import { modelLabel, roleLabel, toolName } from '../../lib/labels';

export type AgentStatus = 'working' | 'waiting' | 'idle';

/** What a card needs of an agent (a project's or an organization's). */
export interface AgentLike {
  role: string;
  name: string;
  tier: string;
  runtime: string;
  enabled: boolean;
  description?: string;
  custom?: boolean;
}

const ROLE_ICONS: Record<string, LucideIcon> = {
  'chief-of-staff': Crown,
  researcher: BookOpen,
  'product-manager': ClipboardList,
  'ui-designer': Palette,
  'visual-identity': Sparkles,
  'design-critic': Eye,
  architect: DraftingCompass,
  'backend-builder': Server,
  'frontend-builder': Monitor,
  'mobile-builder': Smartphone,
  'code-reviewer': Feather,
  'qa-tester': FlaskConical,
  'security-reviewer': ShieldCheck,
  devops: Cloud,
  'tech-writer': PenLine,
  marketer: Megaphone,
  'brand-strategist': Sparkles,
  'content-writer': FileText,
  'seo-specialist': Search,
  'social-media': Share2,
  'performance-ads': ChartColumn,
  'launch-pr': Newspaper,
  finance: Wallet,
  recruiter: UserPlus,
};

const MODEL_STYLES: Record<string, string> = {
  fable: 'bg-gold-bg text-gold-ink',
  opus: 'bg-lapis-bg text-lapis-ink',
  sonnet: 'bg-faience-bg text-faience',
  haiku: 'bg-malachite-bg text-malachite',
  codex: 'bg-ochre-bg text-ochre',
};

export const STATUS_TEXT: Record<AgentStatus, string> = { working: 'Working now', waiting: 'Waiting for your approval', idle: 'Idle' };

export function modelOf(a: Pick<AgentLike, 'tier' | 'runtime'>): string {
  return a.runtime === 'codex' ? 'codex' : a.tier;
}

/** The colour of a department's office room, in this theme; `own` is the colour the organization gave its own department. */
export function useDepartmentColour(): (id: string, index: number, own?: string) => string {
  const { theme } = useTheme();
  const k = theme === 'dark' ? 1 : 0;
  return (id, index, own) => ((own && DEPARTMENT_PALETTE[own]) || DEPARTMENT_STYLES[id] || ROTATION[index % ROTATION.length] || OWNER_STYLE).c[k];
}

export function AgentIcon({ role, colour, size = 36 }: { role: string; colour: string; size?: number }) {
  const Icon = ROLE_ICONS[role] ?? Bot;
  return (
    <span aria-hidden="true" className="flex flex-none items-center justify-center rounded-[10px]" style={{ width: size, height: size, background: `${colour}2e`, color: colour }}>
      <Icon size={Math.round(size * 0.5)} strokeWidth={1.75} />
    </span>
  );
}

/** The model's family colours it; an exact version is shown short ("opus 5.6"). */
export function ModelBadge({ model }: { model: string }) {
  const label = modelLabel(model);
  return <span className={cn('inline-flex h-[18px] items-center rounded-full px-1.5 font-mono text-[11px] font-semibold', MODEL_STYLES[label.split(' ')[0]!] ?? 'bg-band text-ink-2')}>{model === 'codex' ? 'Codex' : label}</span>;
}

export function StatusDot({ status }: { status: AgentStatus }) {
  return (
    <span className="flex flex-none items-center" title={t(STATUS_TEXT[status])}>
      <span aria-hidden="true" className={cn('size-2 rounded-full', status === 'working' ? 'live-dot bg-faience text-faience' : status === 'waiting' ? 'bg-gold' : 'bg-line-strong')} />
      <span className="sr-only">{t(STATUS_TEXT[status])}</span>
    </span>
  );
}

/** `ai`: the tool and model on a line of their own, instead of the model beside the role. */
export function AgentTile({ a, colour, status, action, note, ai, children }: { a: AgentLike; colour: string; status: AgentStatus | null; ai?: boolean; action?: ReactNode; note?: string; children?: ReactNode }) {
  return (
    <li title={a.description || undefined} className={cn('flex min-w-0 flex-col gap-1.5 rounded-btn border border-line bg-surface p-2.5', !a.enabled && 'border-dashed bg-subtle')}>
      <span className="flex min-w-0 items-center gap-2.5">
        <span className={cn('flex min-w-0 flex-1 items-center gap-2.5', !a.enabled && 'opacity-55')}>
          <AgentIcon role={a.role} colour={colour} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-semibold">{a.name}</span>
              {status ? <StatusDot status={status} /> : null}
              {a.custom ? <span className="flex-none rounded-full border border-line-strong px-1.5 text-[11px] leading-4 text-ink-2">{t('custom')}</span> : null}
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-xs text-muted">{note ?? roleLabel(a.role)}</span>
              {ai ? null : <ModelBadge model={modelOf(a)} />}
            </span>
            {ai ? (
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-2">
                <bdi className="truncate">{toolName(a.runtime)}</bdi>
                <ModelBadge model={a.tier} />
              </span>
            ) : null}
          </span>
        </span>
        {action}
      </span>
      {children}
    </li>
  );
}

/** Horus (or the lead of a department like Leadership): alone on top, in a larger card. */
export function LeadCard({ a, colour, status, title, children }: { a: AgentLike; colour: string; status: AgentStatus | null; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-card border p-4" style={{ borderColor: `${colour}55`, background: `${colour}10` }}>
      <div className="flex flex-wrap items-center gap-3.5">
        <AgentIcon role={a.role} colour={colour} size={52} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-center gap-2">
            <span className="font-display text-xl leading-6">{a.name}</span>
            {status ? <StatusDot status={status} /> : null}
          </span>
          <span className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
            {title} · {roleLabel(a.role)}
            <ModelBadge model={modelOf(a)} />
          </span>
        </span>
        <span className="text-xs text-muted">{t(STATUS_TEXT[status ?? 'idle'])}</span>
      </div>
      {children}
    </div>
  );
}

/**
 * The cards of one department. Columns as many as fit (at least `min` px each); when the cards need more
 * than one row, the columns are fewer so the rows come out even (9 cards: 5 + 4 or 3 + 3 + 3, not 8 + 1).
 */
export function AgentGrid({ count, min = 230, gap = 8, children }: { count: number; min?: number; gap?: number; children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  const [cols, setCols] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const fits = Math.max(1, Math.floor((el.clientWidth + gap) / (min + gap)));
      setCols(count <= fits ? fits : Math.ceil(count / Math.ceil(count / fits)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [count, min, gap]);
  return (
    <ul ref={ref} className="m-0 grid list-none p-0" style={{ gap, gridTemplateColumns: cols ? `repeat(${cols}, minmax(0, 1fr))` : `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))` }}>
      {children}
    </ul>
  );
}
