// Linking laptops to a Deir server, two Settings sections:
// - on a laptop (local mode), "Server link": the server address and a one-time code, the status, Unlink;
// - on the server, "Devices": make a link code for your laptop, and the linked laptops you may see, to revoke.
// The device token never reaches the browser; the link code is shown once.
import { useState, type FormEvent, type ReactNode } from 'react';
import { Laptop } from 'lucide-react';
import { ScrollBox, Stepped } from '../ui/scroll';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { ConfirmDialog } from '../ui/dialog';
import { Field, FormMessage, Input } from '../ui/input';
import { ErrorState, LoadingState } from '../work/ui';
import { useApi } from '../../hooks/useApi';
import { devices as devicesApi, errorMessage, serverLink, serverUrlMessage, serverUrlProblem, type DeviceInfo, type ServerLinkStatus, type SyncStatus } from '../../lib/api';
import { dateTime, relativeTime } from '../../lib/format';
import { t } from '../../lib/i18n';
import { rich } from '../../lib/rich';

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <Card className="gap-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 font-display text-xl leading-[26px]">{title}</h2>
        {note ? <p className="m-0 text-[13px] text-muted">{note}</p> : null}
      </div>
      {children}
    </Card>
  );
}

const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return url ?? '';
  }
};

/** The sync status line of a linked laptop: up to date, waiting, retrying, or what the server refused. */
export function syncLine(s: SyncStatus): { text: string; tone: 'ok' | 'wait' | 'problem' } {
  const waiting = s.outbox.pending;
  if (s.state === 'retrying') {
    return { text: t('The server cannot be reached; {count} changes wait and go up when it answers.', { count: String(waiting) }), tone: 'problem' };
  }
  if (s.outbox.rejected.length) return { text: t('{count} changes were refused by the server.', { count: String(s.outbox.rejected.length) }), tone: 'problem' };
  if (waiting) return { text: t('{count} changes wait to go up.', { count: String(waiting) }), tone: 'wait' };
  if (s.last_push_at) return { text: t('Up to date. Last sent {when}.', { when: relativeTime(s.last_push_at) }), tone: 'ok' };
  return { text: t('Up to date.'), tone: 'ok' };
}

function SyncStatusLine() {
  const sync = useApi(() => serverLink.sync(), []);
  if (!sync.data) return null;
  const line = syncLine(sync.data);
  const held = sync.data.outbox.held;
  const refused = sync.data.outbox.rejected;
  return (
    <div className="flex flex-col gap-1 text-[13px]" role="status">
      <span className={line.tone === 'problem' ? 'text-ochre' : 'text-muted'}>{line.text}</span>
      {held ? <span className="text-xs text-muted">{t('{count} changes belong to projects that are not on the server, or set not to sync; they are kept here.', { count: String(held) })}</span> : null}
      {refused.length ? (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs text-muted">
          {refused.slice(0, 5).map((r, i) => (
            <li key={i}>
              <bdi dir="ltr">{r.project ? `${r.project.org ?? '-'}/${r.project.id}` : '?'}</bdi> · {r.kind} · <bdi dir="ltr">{r.reason}</bdi>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Local mode: this laptop's link to a server. */
export function ServerLinkSection() {
  const status = useApi(() => serverLink.status(), []);
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const s: ServerLinkStatus | undefined = status.data;

  const link = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(null);
    const problem = serverUrlProblem(url);
    setUrlError(problem ? serverUrlMessage(problem) : null);
    if (problem) return;
    if (!code.trim()) return setError(t('Type the link code from the server.'));
    setBusy(true);
    try {
      await serverLink.link(url.trim(), code.trim());
      setCode('');
      setDone(t('Linked. This laptop now belongs to your account on the server.'));
      status.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await serverLink.unlink();
      setDone(r.told_server ? t('Unlinked. The server revoked this laptop.') : t('Unlinked here. The server could not be told: revoke this laptop on its Devices list.'));
      status.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <Section title={t('Server link')} note={t('Connect this laptop to your account on a Deir server. Only HTTPS servers are accepted (http://localhost too).')}>
      {status.error && !s ? <ErrorState message={status.error} onRetry={status.reload} /> : null}
      {status.loading && !s ? <LoadingState /> : null}
      {s && s.state !== 'unlinked' ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-line pt-4">
          <div className="flex min-w-[240px] flex-1 flex-col gap-1">
            <span className="flex items-center gap-2 font-semibold">
              {s.state === 'linked'
                ? rich(t('Linked to {server} as {name}'), { server: <bdi dir="ltr">{hostOf(s.server_url)}</bdi>, name: <bdi>{s.user?.name ?? ''}</bdi> })
                : t('Unlinked by the server')}
              {s.state === 'linked' ? <Badge>{t('Linked')}</Badge> : null}
            </span>
            <span className="text-[13px] text-muted">
              {s.state === 'linked'
                ? rich(t('This laptop is {device} on the server. Its token is renewed by itself every 30 days.'), { device: <bdi dir="ltr">{s.device_name ?? ''}</bdi> })
                : s.state === 'expired'
                  ? t('The token was not used for 90 days and stopped working. Unlink, then link again with a new code.')
                  : t('This laptop was revoked on the server. Unlink, then link again with a new code.')}
            </span>
            {s.linked_at ? <span className="text-xs text-muted">{t('Linked {when}', { when: dateTime(s.linked_at) })}</span> : null}
            {s.state === 'linked' ? <SyncStatusLine /> : null}
          </div>
          <Button variant="danger" onClick={() => setConfirming(true)} disabled={busy}>
            {t('Unlink')}
          </Button>
        </div>
      ) : null}
      {s && s.state === 'unlinked' ? (
        <form onSubmit={(e) => void link(e)} noValidate className="flex flex-col gap-4 border-t border-line pt-4">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-4">
            <Field label={t('Server address')} hint={t('For example https://deir.example.com')} error={urlError}>
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  dir="ltr"
                  type="url"
                  inputMode="url"
                  autoComplete="url"
                  placeholder="https://deir.example.com"
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              )}
            </Field>
            <Field label={t('Link code')} hint={t('On the server: Settings, Devices, Link a laptop. It works once, for 10 minutes.')}>
              {({ id, describedBy }) => (
                <Input
                  id={id}
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="deir_lc_XXXX-XXXX-XXXX-XXXX"
                  aria-describedby={describedBy}
                  className="font-mono"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              )}
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? t('Linking…') : t('Link this laptop')}
            </Button>
            <span className="text-[13px] text-muted">{rich(t('Or at a terminal: {command}'), { command: <code dir="ltr">deir link https://deir.example.com</code> })}</span>
          </div>
        </form>
      ) : null}
      <FormMessage kind="error">{error}</FormMessage>
      <FormMessage kind="success">{done}</FormMessage>
      <ConfirmDialog
        open={confirming}
        title={t('Unlink this laptop?')}
        confirmLabel={t('Unlink')}
        busy={busy}
        onConfirm={() => void unlink()}
        onClose={() => setConfirming(false)}
      >
        {t('The token is removed from this laptop and the server is told to revoke it. You can link again later with a new code.')}
      </ConfirmDialog>
    </Section>
  );
}

/** Server mode: make a link code, and the linked laptops this person may see. */
export function DevicesSection({ me }: { me: string }) {
  const list = useApi(() => devicesApi.list(), []);
  const [made, setMade] = useState<{ code: string; expires_at: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<DeviceInfo | null>(null);

  const makeCode = async () => {
    setError(null);
    setBusy(true);
    try {
      setMade(await devicesApi.linkCode());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (d: DeviceInfo) => {
    setBusy(true);
    setError(null);
    try {
      await devicesApi.revoke(d.id);
      list.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      setRevoking(null);
    }
  };

  const rows = list.data?.devices ?? [];
  return (
    <Section title={t('Devices')} note={t('Laptops linked to this server. A laptop sends only metadata (sessions, approvals, spend), never code or prompts.')}>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <Button variant="primary" onClick={() => void makeCode()} disabled={busy}>
          <Laptop size={16} aria-hidden="true" />
          {t('Link a laptop')}
        </Button>
        <span className="text-[13px] text-muted">{t('Makes a one-time code for your account. Type it on the laptop within 10 minutes.')}</span>
      </div>
      {made ? (
        <div className="flex flex-col gap-2 rounded-card border border-line bg-subtle p-4">
          <span className="text-[13px] font-semibold">{t('Your link code')}</span>
          <code dir="ltr" className="self-start rounded-md bg-band px-3 py-2 font-mono text-lg tracking-wide select-all">
            {made.code}
          </code>
          <span className="text-[13px] text-muted">
            {rich(t('On the laptop: Settings, Server link, with this address: {url}. Or run {command} and type the code. It expires {when} and works once; it is not shown again.'), {
              url: <code dir="ltr">{window.location.origin}</code>,
              command: <code dir="ltr">deir link {window.location.origin}</code>,
              when: relativeTime(made.expires_at),
            })}
          </span>
        </div>
      ) : null}
      <FormMessage kind="error">{error}</FormMessage>
      {list.error && !list.data ? <ErrorState message={list.error} onRetry={list.reload} /> : null}
      {list.loading && !list.data ? <LoadingState /> : null}
      {list.data ? (
        rows.length ? (
          <ScrollBox size="table" table className="-mx-5">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col" className="text-start">
                    {t('Laptop')}
                  </th>
                  <th scope="col" className="text-start">
                    {t('Person')}
                  </th>
                  <th scope="col" className="text-start">
                    {t('Last seen')}
                  </th>
                  <th scope="col" className="text-start">
                    {t('Linked')}
                  </th>
                  <th scope="col">
                    <span className="sr-only">{t('Revoke')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                <Stepped items={rows} as="tr">{(d) => (
                  <tr key={d.id}>
                    <th scope="row" className="text-start">
                      <span className="flex flex-col">
                        <bdi dir="ltr" className="text-start font-mono text-[13px] font-semibold">
                          {d.name}
                        </bdi>
                        <span className="text-xs text-muted">
                          <bdi dir="ltr">
                            {d.platform} · Deir {d.deir_version}
                          </bdi>
                        </span>
                      </span>
                    </th>
                    <td className="text-[13px]">{d.user.id === me ? t('You') : d.user.name}</td>
                    <td className="text-[13px]">
                      {d.last_seen_at ? (
                        <span className="flex flex-col">
                          <span>{relativeTime(d.last_seen_at)}</span>
                          {d.last_ip ? (
                            <span className="text-xs text-muted">
                              <bdi dir="ltr">{d.last_ip}</bdi>
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        <span className="text-muted">{t('Not yet')}</span>
                      )}
                    </td>
                    <td className="text-[13px] text-muted">{dateTime(d.created_at)}</td>
                    <td className="text-end">
                      {d.revoked_at ? (
                        <Badge>{t('Revoked')}</Badge>
                      ) : (
                        <Button variant="link" size="sm" onClick={() => setRevoking(d)} disabled={busy} className="text-ochre">
                          {t('Revoke')}
                        </Button>
                      )}
                    </td>
                  </tr>
                )}</Stepped>
              </tbody>
            </table>
          </ScrollBox>
        ) : (
          <p className="m-0 text-[13px] text-muted">{t('No laptop is linked yet.')}</p>
        )
      ) : null}
      <ConfirmDialog
        open={revoking !== null}
        title={t('Revoke {device}?', { device: revoking?.name ?? '' })}
        confirmLabel={t('Revoke')}
        busy={busy}
        onConfirm={() => revoking && void revoke(revoking)}
        onClose={() => setRevoking(null)}
      >
        {t('Its token stops working at once. The laptop keeps its own data and can be linked again with a new code.')}
      </ConfirmDialog>
    </Section>
  );
}
