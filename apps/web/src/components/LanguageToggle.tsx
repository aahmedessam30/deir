import { useLocale } from '../hooks/useLocale';
import { cn } from '../lib/cn';
import { t, type Locale } from '../lib/i18n';

const options: { value: Locale; short: string; label: string; lang: string }[] = [
  { value: 'en', short: 'EN', label: 'English', lang: 'en' },
  { value: 'ar', short: 'ع', label: 'العربية', lang: 'ar' },
];

/** English or Arabic (right to left). Remembered on this device, and the agents talk to you in it too. */
export function LanguageToggle({ className }: { className?: string }) {
  const { locale, setLocale } = useLocale();
  return (
    <div role="group" aria-label={t('Language')} className={cn('inline-flex items-center gap-0.5 rounded-btn border border-line bg-subtle p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          lang={o.lang}
          aria-pressed={locale === o.value}
          aria-label={o.label}
          title={o.label}
          onClick={() => setLocale(o.value)}
          className={cn(
            'inline-flex h-8 min-w-8 cursor-pointer items-center justify-center rounded-[7px] border border-transparent px-1.5 text-xs font-semibold',
            locale === o.value ? 'border-line bg-surface text-ink shadow-card' : 'text-muted hover:text-ink',
          )}
        >
          {o.short}
        </button>
      ))}
    </div>
  );
}
