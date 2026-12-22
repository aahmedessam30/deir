import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '../hooks/useTheme';
import type { ThemeChoice } from '../lib/theme';
import { cn } from '../lib/cn';
import { t } from '../lib/i18n';

const options: { value: ThemeChoice; label: string; Icon: typeof Sun }[] = [
  { value: 'system', label: 'Use the system theme', Icon: Monitor },
  { value: 'light', label: 'Light theme', Icon: Sun },
  { value: 'dark', label: 'Dark theme', Icon: Moon },
];

/** System, light or dark. The choice is remembered on this device. */
export function ThemeToggle({ className }: { className?: string }) {
  const { choice, setChoice } = useTheme();
  return (
    <div role="group" aria-label={t('Theme')} className={cn('inline-flex items-center gap-0.5 rounded-btn border border-line bg-subtle p-0.5', className)}>
      {options.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={choice === value}
          aria-label={t(label)}
          title={t(label)}
          onClick={() => setChoice(value)}
          className={cn(
            'inline-flex size-8 cursor-pointer items-center justify-center rounded-[7px] border border-transparent',
            choice === value ? 'border-line bg-surface text-ink shadow-card' : 'text-muted hover:text-ink',
          )}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
