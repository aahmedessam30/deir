// Settings, server mode: which linked laptops are online now, each with a dot (the Devices list beside it has
// the details and Revoke).
import { useAuth } from '../../auth/AuthProvider';
import { relativeTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { OnlineDot } from '../presence/OnlineDot';
import { useLaptopPresence } from '../presence/presence';

export function DevicesOnline() {
  const { mode } = useAuth();
  const { data } = useLaptopPresence(mode === 'server');
  const devices = data?.devices ?? [];
  if (!data) return null;
  if (!devices.length) return <p className="m-0 border-t border-line pt-4 text-[13px] text-muted">{t('No laptop is linked yet.')}</p>;
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-4">
      <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t('Laptops online')}>
        {devices.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px]">
            <OnlineDot online={d.online} silent />
            <bdi dir="ltr" className="font-mono font-semibold">
              {d.name}
            </bdi>
            <span className={d.online ? 'text-malachite' : 'text-muted'}>
              {d.online ? t('Online') : d.last_seen_at ? t('Offline, last seen {when}', { when: relativeTime(d.last_seen_at) }) : t('Offline')}
            </span>
            {d.mine ? <span className="text-xs text-muted">{t('Yours')}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
