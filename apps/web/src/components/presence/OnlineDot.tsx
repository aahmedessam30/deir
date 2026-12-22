import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';

/**
 * A small dot: green and filled when online, a grey ring when not (shape as well as colour). It never moves.
 * The state is read out as text unless `silent` (when the words beside it already say it).
 */
export function OnlineDot({ online, silent, className }: { online: boolean; silent?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex flex-none items-center', className)}>
      <span aria-hidden="true" className={cn('size-2 rounded-full', online ? 'bg-malachite' : 'border border-faint bg-transparent')} />
      {silent ? null : <span className="sr-only">{online ? t('Online') : t('Offline')}</span>}
    </span>
  );
}
