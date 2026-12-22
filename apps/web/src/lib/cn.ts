import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// tailwind-merge must know the custom font-size-free text colours of our theme (text-ink, text-muted...)
// so that "text-sm text-muted" keeps both classes.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      color: [
        'bg', 'side', 'surface', 'subtle', 'band', 'active', 'ink', 'ink-2', 'muted', 'faint', 'line', 'line-strong',
        'lapis', 'lapis-hover', 'lapis-ink', 'on-lapis', 'lapis-bg', 'gold', 'gold-ink', 'on-gold', 'gold-bg',
        'faience', 'faience-bg', 'malachite', 'malachite-bg', 'ochre', 'ochre-bg',
      ],
    },
  },
});

/** Join class names; later Tailwind classes win over earlier ones of the same kind. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
