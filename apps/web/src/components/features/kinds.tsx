// The kinds of work (WORK_KINDS in @deir/core) as the dashboard names and draws them. Every word for a kind
// comes from here, so a kind can be renamed in one place. Kinds have an icon and no colour: on these pages
// colours mean states.
import { BookOpen, PenTool, Sparkles, Wrench, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';

export const KINDS = ['feature', 'fix', 'docs', 'design'] as const;
export type Kind = (typeof KINDS)[number];

export const isKind = (k: string | null | undefined): k is Kind => !!k && (KINDS as readonly string[]).includes(k);

/** An item of an unknown kind (from a newer laptop, say) is shown as a feature. */
export const asKind = (k: string | null | undefined): Kind => (isKind(k) ? k : 'feature');

const ICON: Record<Kind, LucideIcon> = { feature: Sparkles, fix: Wrench, docs: BookOpen, design: PenTool };

/** One item's kind: "Fix". The "|kind" keys keep these apart from the office's department names. */
export function kindLabel(k: Kind): string {
  switch (k) {
    case 'feature':
      return t('Feature|kind');
    case 'fix':
      return t('Fix|kind');
    case 'docs':
      return t('Docs|kind');
    case 'design':
      return t('Design|kind');
  }
}

/** A kind as a list of items: "Fixes". */
export function kindPlural(k: Kind): string {
  switch (k) {
    case 'feature':
      return t('Features|kinds');
    case 'fix':
      return t('Fixes|kinds');
    case 'docs':
      return t('Docs|kinds');
    case 'design':
      return t('Design|kinds');
  }
}

/** The kind of an item: a quiet icon and word in a list's grey line, or an outlined pill on the item's page. */
export function KindTag({ kind, pill, className }: { kind: string; pill?: boolean; className?: string }) {
  const k = asKind(kind);
  const Icon = ICON[k];
  return (
    <span
      className={cn(
        'inline-flex flex-none items-center gap-1 whitespace-nowrap',
        pill ? 'h-[22px] rounded-full border border-line-strong px-2 text-xs font-semibold text-ink-2' : 'text-[13px] font-medium text-ink-2',
        className,
      )}
    >
      <Icon size={pill ? 12 : 13} aria-hidden="true" className="text-muted" />
      {kindLabel(k)}
    </span>
  );
}
