// /share: open this office on a phone. Sharing is started by the owner in a terminal ("deir share"); this
// page shows where it listens, makes a one-time pairing code as a QR code to scan, stops sharing, and lists
// the paired phones to revoke. A phone never reaches this page's routes.
import { useEffect, useState, type ReactNode } from 'react';
import { Smartphone } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { QrCode } from '../components/share/QrCode';
import { share, type PairingLink, type PhoneInfo } from '../components/share/api';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { ConfirmDialog } from '../components/ui/dialog';
import { FormMessage } from '../components/ui/input';
import { ErrorState, LoadingState } from '../components/work/ui';
import { useApi } from '../hooks/useApi';
import { errorMessage } from '../lib/api';
import { dateTime, relativeTime } from '../lib/format';
import { t } from '../lib/i18n';
import { rich } from '../lib/rich';

function Section({ title, note, children, action }: { title: string; note?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <Card className="gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="m-0 font-display text-xl leading-[26px]">{title}</h2>
          {note ? <p className="m-0 text-[13px] text-muted">{note}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

const kindLabel = (kind: 'lan' | 'tailscale') => (kind === 'lan' ? t('Same Wi-Fi') : t('Tailscale'));

export default function Share() {
  const status = useApi(() => share.status(), []);
  const [code, setCode] = useState<{ expires_at: string; links: PairingLink[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<PhoneInfo | null>(null);
  const s = status.data;
  const { reload } = status;

  // While a code is on screen, look for the phone that scans it; drop the code once it expires.
  useEffect(() => {
    if (!code) return;
    const left = Date.parse(code.expires_at) - Date.now();
    const poll = window.setInterval(reload, 4000);
    const expire = window.setTimeout(() => setCode(null), Math.max(0, left));
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(expire);
    };
  }, [code, reload]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const makeCode = () => run(async () => setCode(await share.pairingCode()));
  const stop = () =>
    run(async () => {
      await share.stop();
      setCode(null);
      setDone(t('Sharing stopped. Paired phones stay paired until you revoke them.'));
      reload();
    });
  const revoke = (p: PhoneInfo) =>
    run(async () => {
      await share.revoke(p.id);
      setRevoking(null);
      setDone(t('{name} is unpaired.', { name: p.name }));
      reload();
    });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('Open on your phone')} description={t('Scan a code with your phone to open this office there. Only the phones you pair get in.')} />
      {status.error && !s ? <ErrorState message={status.error} onRetry={reload} /> : null}
      {status.loading && !s ? <LoadingState /> : null}
      {s ? (
        <>
          <Section
            title={t('Sharing')}
            note={
              s.sharing
                ? t('This office also listens on this computer’s network address, over HTTPS, until you stop it.')
                : rich(t('Not sharing. To start, run {command} in a terminal on this computer. Agents cannot start it.'), { command: <code dir="ltr">deir share</code> })
            }
            action={
              s.sharing ? (
                <Button variant="danger" onClick={() => void stop()} disabled={busy}>
                  {t('Stop sharing')}
                </Button>
              ) : (
                <Badge>{t('Not sharing')}</Badge>
              )
            }
          >
            {s.sharing ? (
              <ul className="m-0 flex list-none flex-col gap-2 border-t border-line p-0 pt-4">
                {s.addresses.map((a) => (
                  <li key={a.host} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Badge tone="live" dot>
                      {kindLabel(a.kind)}
                    </Badge>
                    <code dir="ltr" className="font-mono text-[13px]">
                      {a.url}
                    </code>
                  </li>
                ))}
                {s.started_at ? <li className="text-xs text-muted">{t('Sharing since {when}', { when: dateTime(s.started_at) })}</li> : null}
                {s.fingerprint ? (
                  <li className="text-xs text-muted">
                    {rich(t('Certificate fingerprint: {value}'), { value: <code dir="ltr" className="break-all font-mono">{s.fingerprint}</code> })}
                  </li>
                ) : null}
              </ul>
            ) : null}
          </Section>

          {s.sharing ? (
            <Section
              title={t('Pair a phone')}
              note={t('The code works once, for 5 minutes. The phone warns about the certificate the first time, unless you install the Deir share certificate authority on it.')}
              action={
                <Button variant="primary" onClick={() => void makeCode()} disabled={busy}>
                  <Smartphone size={16} aria-hidden="true" />
                  {code ? t('New code') : t('Show a pairing code')}
                </Button>
              }
            >
              {code ? (
                <div className="flex flex-wrap gap-6 border-t border-line pt-4">
                  {code.links.map((l) => (
                    <figure key={l.host} className="m-0 flex flex-col items-center gap-2">
                      <div className="rounded-card border border-line bg-white p-2">
                        <QrCode rows={l.qr} label={t('QR code to pair a phone ({kind})', { kind: kindLabel(l.kind) })} />
                      </div>
                      <figcaption className="flex flex-col items-center gap-0.5 text-center">
                        <span className="font-semibold">{kindLabel(l.kind)}</span>
                        <bdi dir="ltr" className="font-mono text-xs text-muted">
                          {l.host}
                        </bdi>
                        <span className="max-w-[220px] text-xs text-ink-2">
                          {l.kind === 'tailscale' ? t('Recommended for iPhone: no certificate step.') : t('Notifications need the Deir certificate installed and trusted on the phone first.')}
                        </span>
                      </figcaption>
                    </figure>
                  ))}
                  <p className="m-0 basis-full text-[13px] text-muted">{t('Expires {when}.', { when: relativeTime(code.expires_at) })}</p>
                </div>
              ) : null}
            </Section>
          ) : null}

          <Section title={t('Paired phones')} note={t('A phone stays paired until you revoke it, or until it is not used for 30 days.')}>
            {s.phones.length ? (
              <ul className="m-0 flex list-none flex-col border-t border-line p-0">
                {s.phones.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-3 last:border-b-0">
                    <Smartphone size={18} aria-hidden="true" className="text-muted" />
                    <div className="flex min-w-[200px] flex-1 flex-col gap-0.5">
                      <span className="font-semibold">
                        <bdi>{p.name}</bdi>
                      </span>
                      <span className="text-xs text-muted">
                        {t('Paired {when}', { when: dateTime(p.created_at) })}
                        {p.last_seen_at ? ` · ${t('Last seen {when}', { when: relativeTime(p.last_seen_at) })}` : ''}
                        {p.last_ip ? (
                          <>
                            {' · '}
                            <bdi dir="ltr">{p.last_ip}</bdi>
                          </>
                        ) : null}
                      </span>
                    </div>
                    <Button variant="danger" size="sm" onClick={() => setRevoking(p)} disabled={busy}>
                      {t('Revoke')}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 border-t border-line pt-4 text-[13px] text-muted">{t('No paired phones yet.')}</p>
            )}
          </Section>
        </>
      ) : null}
      <FormMessage kind="error">{error}</FormMessage>
      <FormMessage kind="success">{done}</FormMessage>
      <ConfirmDialog
        open={revoking !== null}
        title={t('Revoke this phone?')}
        confirmLabel={t('Revoke')}
        busy={busy}
        onConfirm={() => revoking && void revoke(revoking)}
        onClose={() => setRevoking(null)}
      >
        {t('It is out at once. To use it again, pair it again with a new code.')}
      </ConfirmDialog>
    </div>
  );
}
