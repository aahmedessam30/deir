import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** A white (graphite in dark) card with a hairline border, 14px radius. */
export function Card({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={cn('flex min-w-0 flex-col gap-3.5 rounded-card border border-line bg-surface p-5 shadow-card', className)} {...props} />;
}

/**
 * A row of cards side by side. Every card in a row is as tall as the tallest one (grid items stretch and a
 * Card is a flex column), so no card ends higher than its neighbour; rows wrap to one column on narrow
 * screens. `min` is the narrowest a card may get before the row wraps.
 */
export function CardRow({ min = 440, className, style, ...props }: HTMLAttributes<HTMLDivElement> & { min?: number }) {
  return (
    <div
      className={cn('grid items-stretch gap-5 [&>*]:h-full', className)}
      style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(${min}px, 100%), 1fr))`, ...style }}
      {...props}
    />
  );
}

/** A card's title row: Marcellus heading, an optional note and an optional action on the right. */
export function CardHeader({ title, note, action, className }: { title: ReactNode; note?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="m-0 font-display text-xl leading-[26px]">{title}</h2>
        {note ? <span className="text-[13px] text-muted">{note}</span> : null}
      </div>
      {action ? <div className="ms-auto flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}
