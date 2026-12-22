import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: ReactNode;
  title?: string;
}

/**
 * One choice out of a few, drawn as a toggle: a radio group, so Tab lands on the chosen option and the
 * arrow keys move the choice (in reading order, also right to left).
 *
 *   sm: a compact inline pill (theme, language, playback speed).
 *   md: fills its row, each option an equal share (time range, mode).
 */
export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled,
  size = 'sm',
  className,
}: {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (v: T) => void;
  /** The whole control, or one option at a time. */
  disabled?: boolean | ((v: T) => boolean);
  size?: 'sm' | 'md';
  className?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const off = (v: T) => (typeof disabled === 'function' ? disabled(v) : !!disabled);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    let step = keys[e.key];
    if (!step) return;
    e.preventDefault();
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && getComputedStyle(e.currentTarget).direction === 'rtl') step = -step;
    const open = options.filter((o) => !off(o.value));
    const at = open.findIndex((o) => o.value === value);
    const next = open[(at + step + open.length) % open.length];
    if (!next || next.value === value) return;
    onChange(next.value);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[options.indexOf(next)]?.focus();
  }

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn(
        size === 'sm' ? 'inline-flex items-center gap-0.5 rounded-btn border border-line bg-subtle p-0.5' : 'box-border flex gap-1 rounded-[11px] bg-band p-1',
        className,
      )}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={off(o.value)}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cn(
              'cursor-pointer items-center justify-center border font-semibold disabled:cursor-not-allowed disabled:opacity-55',
              size === 'sm' ? 'inline-flex min-h-8 rounded-[7px] px-3 text-[13px]' : 'flex min-h-[38px] min-w-0 flex-1 gap-2 whitespace-nowrap rounded-lg px-2.5 text-sm',
              on ? 'border-line-strong bg-surface text-ink shadow-card' : 'border-transparent bg-transparent text-muted hover:text-ink',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
