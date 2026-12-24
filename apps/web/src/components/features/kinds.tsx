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

/** The icon of a kind. */
export const kindIcon = (k: Kind): LucideIcon => ICON[k];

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

/** What an item of a kind goes through, from the lane it runs on in its project, in one line. */
export function laneLine(lane: string): string {
  switch (lane) {
    case 'full':
      return t('Research, criteria and a plan you approve, a design when it has screens, then tests, the build, reviews and your merge.');
    case 'fast':
      return t('Straight to the build (a design first when it has screens), then reviews and your merge.');
    case 'fix':
      return t('Reproduce the bug and plan the fix, a test that fails on it, the fix, reviews and your merge.');
    case 'docs':
      return t('The tech writer changes the docs, a reviewer checks them against the code, then your merge.');
    case 'design':
      return t('Research, a spec you approve, the design and its critique. No code.');
    default:
      return t('Runs on the {lane} lane.', { lane });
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
