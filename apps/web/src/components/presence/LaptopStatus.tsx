// The top bar, server mode: whether the signed-in person's laptops are online, as a laptop with a dot (and, on
// wider screens, a few words) that leads to Settings. Shows nothing in local mode or without a linked laptop.
import { Laptop } from 'lucide-react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { formatNumber, t } from '../../lib/i18n';
import { paths } from '../../lib/paths';
import { OnlineDot } from './OnlineDot';
import { useLaptopPresence } from './presence';

export function LaptopStatus() {
  const { mode } = useAuth();
  const { data } = useLaptopPresence(mode === 'server');
  const mine = data?.devices.filter((d) => d.mine) ?? [];
  if (mode !== 'server' || !mine.length) return null;
  const online = mine.filter((d) => d.online).length;
  const label =
    mine.length === 1
      ? online
        ? t('Your laptop is online')
        : t('Your laptop is offline')
      : t('{n} of {total} laptops online', { n: formatNumber(online), total: formatNumber(mine.length) });
  return (
    <Link
      to={paths.settings()}
      title={mine.map((d) => `${d.name}: ${d.online ? t('Online') : t('Offline')}`).join('\n')}
      className="flex h-9 min-w-8 items-center justify-center gap-2 rounded-btn px-1 text-[13px] text-ink-2 no-underline hover:bg-band hover:text-ink sm:px-2"
    >
      <span className="relative flex">
        <Laptop size={18} aria-hidden="true" />
        <OnlineDot online={online > 0} silent className="absolute -end-1 -top-1 rounded-full bg-bg p-px" />
      </span>
      <span className="sr-only sm:not-sr-only">{label}</span>
    </Link>
  );
}
