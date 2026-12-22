import { cva, type VariantProps } from 'class-variance-authority';
import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** Pills. Pick the tone by meaning: waiting (gold), live (faience), done (malachite), danger (ochre), action (lapis). */
export const badgeVariants = cva('inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full border border-transparent px-2 text-xs font-semibold', {
  variants: {
    tone: {
      neutral: 'bg-band text-ink-2',
      waiting: 'bg-gold-bg text-gold-ink',
      live: 'bg-faience-bg text-faience',
      done: 'bg-malachite-bg text-malachite',
      danger: 'bg-ochre-bg text-ochre',
      action: 'bg-lapis-bg text-lapis-ink',
    },
  },
  defaultVariants: { tone: 'neutral' },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {
  /** Show a dot before the text (pulses for live). */
  dot?: boolean;
}

export function Badge({ className, tone, dot, children, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)} {...props}>
      {dot ? <span aria-hidden="true" className={cn('size-[7px] rounded-full bg-current', tone === 'live' && 'live-dot')} /> : null}
      {children}
    </span>
  );
}

/** The gold count bubble of the sidebar (things waiting on you). */
export function CountBubble({ count, className }: { count: number; className?: string }) {
  if (!count) return null;
  return (
    <span className={cn('ms-auto inline-flex h-5 min-w-[22px] items-center justify-center rounded-[10px] bg-gold px-[7px] text-xs font-bold text-on-gold', className)}>
      {count > 99 ? '99+' : count}
    </span>
  );
}
