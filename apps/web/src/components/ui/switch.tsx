// An on/off switch: a button with role="switch", lapis when on, the knob on the inline end (RTL-safe).
import { cn } from '../../lib/cn';

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn('relative h-[22px] w-[38px] flex-none rounded-full border border-transparent transition-colors disabled:opacity-50', on ? 'bg-lapis' : 'bg-line-strong')}
    >
      <span aria-hidden="true" className={cn('absolute top-[2px] size-4 rounded-full bg-surface shadow-card transition-[inset-inline-start]', on ? 'start-[18px]' : 'start-[2px]')} />
    </button>
  );
}
