import { forwardRef, useId, type InputHTMLAttributes, type LabelHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

const control =
  'h-[42px] w-full rounded-btn border border-line-strong bg-surface px-3 text-sm text-ink disabled:bg-subtle disabled:text-muted aria-invalid:border-ochre';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...props }, ref) {
  return <input ref={ref} className={cn(control, className)} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...props }, ref) {
  return <select ref={ref} className={cn(control, 'px-2.5', className)} {...props} />;
});

export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('text-[13px] font-semibold text-ink-2', className)} {...props} />;
}

/** A label, a control and an optional hint or error under it. The control gets the id and aria wiring. */
export function Field({
  label,
  hint,
  error,
  aside,
  action,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  /** Something on the label's line, on the right (for example "Forgot password?"). */
  aside?: ReactNode;
  /**
   * A button that belongs to the input ("Allow", "Add", "Search"): on the input's row, centered, at the input's
   * height (use Button size="field"); the hint or the error goes under both. Same in RTL and on phones.
   */
  action?: ReactNode;
  className?: string;
  children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className="flex items-baseline gap-2">
        <Label htmlFor={id}>{label}</Label>
        {aside ? <span className="ms-auto text-[13px] font-semibold">{aside}</span> : null}
      </div>
      {action ? (
        <div className="flex min-w-0 items-center gap-2 [&>*:first-child]:min-w-0 [&>*:first-child]:flex-1">
          {children({ id, describedBy: hint || error ? hintId : undefined, invalid: !!error })}
          <span className="flex flex-none items-center">{action}</span>
        </div>
      ) : (
        children({ id, describedBy: hint || error ? hintId : undefined, invalid: !!error })
      )}
      {error ? (
        <span id={hintId} role="alert" className="text-xs text-ochre">
          {error}
        </span>
      ) : hint ? (
        <span id={hintId} className="text-xs text-muted">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/** A message under a form: an error (ochre) or a success (malachite). */
export function FormMessage({ kind, children }: { kind: 'error' | 'success' | 'info'; children: ReactNode }) {
  if (!children) return null;
  return (
    <p
      role={kind === 'error' ? 'alert' : 'status'}
      className={cn(
        'm-0 rounded-btn border px-3 py-2 text-[13px]',
        kind === 'error' && 'border-transparent bg-ochre-bg text-ochre',
        kind === 'success' && 'border-transparent bg-malachite-bg text-malachite',
        kind === 'info' && 'border-line bg-subtle text-ink-2',
      )}
    >
      {children}
    </p>
  );
}
