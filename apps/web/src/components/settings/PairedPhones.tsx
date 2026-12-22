// Settings, "Phones" (local mode, on this computer): the phones paired with "deir share", whether each turned
// notifications on, and a test notification to one. Pairing, revoking and stopping are on the /share page.
import { BellOff, BellRing, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useApi } from '../../hooks/useApi';
import { errorMessage } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { share, type PhoneInfo } from '../share/api';
import { Button } from '../ui/button';
import { FormMessage } from '../ui/input';
import { ErrorState, LoadingState } from '../work/ui';

type Msg = { id: string; kind: 'error' | 'success'; text: string } | null;

export function PairedPhones() {
  const status = useApi(() => share.status(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const test = async (p: PhoneInfo) => {
    setBusy(p.id);
    setMsg(null);
    try {
      const r = await share.testPhone(p.id);
      setMsg(r.sent ? { id: p.id, kind: 'success', text: t('Sent. It should arrive in a few seconds.') } : { id: p.id, kind: 'error', text: t('The push service did not take the notification. Turn notifications off and on again on the phone.') });
    } catch (e) {
      setMsg({ id: p.id, kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  if (status.error && !status.data) return <ErrorState message={status.error} onRetry={status.reload} />;
  if (!status.data) return <LoadingState />;
  const s = status.data;

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <p className="m-0 text-[13px] text-ink-2">
        {s.sharing
          ? s.kept
            ? t('The office shares with your phones whenever it runs, on {where}.', { where: s.addresses.map((a) => a.url).join(' · ') })
            : t('Sharing now, until "deir share" stops. For phones that keep working, run "deir share --keep" instead.')
          : s.kept
            ? t('Kept on: the office shares with your phones when it runs.')
            : t('Not sharing. Run "deir share --keep" in a terminal here: the office then shares with your phones whenever it runs.')}
      </p>
      {s.moved_from?.length ? (
        <FormMessage kind="error">
          {t("This computer's network address changed (it was {old}). A phone that added Deir to its Home Screen from the old address needs a new code from the Share page. Reserve this computer's address in your router so it stays the same.", { old: s.moved_from.join(', ') })}
        </FormMessage>
      ) : null}
      {s.phones.length ? (
        <ul className="m-0 flex list-none flex-col p-0">
          {s.phones.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-3 last:border-b-0">
              <Smartphone size={18} aria-hidden="true" className="text-muted" />
              <div className="flex min-w-[200px] flex-1 flex-col gap-0.5">
                <span className="font-semibold">
                  <bdi>{p.name}</bdi>
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted">
                  {p.notifications ? <BellRing size={14} aria-hidden="true" className="text-malachite" /> : <BellOff size={14} aria-hidden="true" />}
                  {p.notifications ? t('Notifications on') : t('Notifications off: turn them on in Settings on the phone')}
                  {p.last_seen_at ? ` · ${t('Last seen {when}', { when: relativeTime(p.last_seen_at) })}` : ''}
                </span>
                {msg?.id === p.id ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
              </div>
              <Button size="sm" onClick={() => void test(p)} disabled={busy !== null || !p.notifications}>
                {t('Send a test notification')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('No paired phones yet.')}</p>
      )}
      <p className="m-0 text-[13px]">
        <Link to="/share" className="text-lapis underline">
          {t('Pair, revoke or stop sharing on the Share page')}
        </Link>
      </p>
    </div>
  );
}
