import { cva, type VariantProps } from 'class-variance-authority';
import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router';
import { cn } from '../../lib/cn';

/** Buttons as in the mockups: lapis primary for the action, white/graphite secondary, ochre-text danger. */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-btn border font-semibold no-underline transition-colors disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer',
  {
    variants: {
      variant: {
        primary: 'bg-lapis text-on-lapis border-lapis hover:bg-lapis-hover hover:border-lapis-hover hover:text-on-lapis',
        secondary: 'bg-surface text-ink border-line-strong hover:bg-band hover:text-ink',
        danger: 'bg-surface text-ochre border-line-strong hover:bg-ochre-bg hover:text-ochre',
        ghost: 'bg-transparent text-ink-2 border-transparent hover:bg-band hover:text-ink',
        /** An action that reads as a link inside text or a row ("Set a limit", "Swap"). */
        link: 'bg-transparent text-lapis-ink border-transparent underline-offset-2 hover:text-lapis-hover hover:underline',
      },
      size: {
        sm: 'min-h-9 px-3.5 text-sm',
        /** The same height as an input (42px), so a button beside a field lines up without a special size. */
        md: 'min-h-[42px] px-3.5 text-sm',
        lg: 'min-h-11 px-4 text-[15px]',
        icon: 'size-10 p-0',
        /** Beside an input, in Field's action: the input's height (42px). */
        field: 'h-[42px] flex-none whitespace-nowrap px-4 text-sm',
      },
    },
    // A link has no box: no padding or minimum height, whatever the size.
    compoundVariants: [{ variant: 'link', class: 'min-h-0 h-auto p-0 rounded-none' }],
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export type ButtonVariants = VariantProps<typeof buttonVariants>;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, ButtonVariants {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ className, variant, size, type = 'button', ...props }, ref) {
  return <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
});

/** A router link that looks like a button. */
export function ButtonLink({ className, variant, size, ...props }: LinkProps & ButtonVariants) {
  return <Link className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
