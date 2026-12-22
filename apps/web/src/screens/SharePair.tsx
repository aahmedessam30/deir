// /pair on the phone: the QR code opened this page with the one-time code in the fragment (#code=...), which
// the browser never sends; the page posts it once and the office answers with the phone's cookie. The page
// then shows the two steps to notifications (add Deir to the Home Screen, open it from there and turn them
// on) and opens the dashboard.
import { useEffect, useRef, useState } from 'react';
import { isIos } from '../pwa/register';
import { AuthLayout, AuthTitle } from '../components/AuthLayout';
import { share } from '../components/share/api';
import { ButtonLink, buttonVariants } from '../components/ui/button';
import { FormMessage } from '../components/ui/input';
import { errorMessage } from '../lib/api';
import { t } from '../lib/i18n';

export default function SharePair() {
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = new URLSearchParams(window.location.hash.slice(1)).get('code') ?? '';
    // The code leaves the address bar (and the history) at once.
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (!code) {
      setError(t('This link has no pairing code. Scan the code on the computer again.'));
      return;
    }
    share.pair(code, '').then(
      () => setPaired(true),
      (e: unknown) => setError(errorMessage(e)),
    );
  }, []);

  return (
    <AuthLayout>
      <AuthTitle title={t('Pairing this phone')} />
      {error ? (
        <div className="flex flex-col gap-4">
          <FormMessage kind="error">{error}</FormMessage>
          <ButtonLink to="/" variant="secondary">
            {t('Open the office')}
          </ButtonLink>
        </div>
      ) : paired ? (
        <div className="flex flex-col gap-4">
          <p role="status" className="m-0 font-semibold text-malachite">
            {t('This phone is paired. It stays paired: no need to scan again.')}
          </p>
          <p className="m-0 text-[13px] text-ink-2">{t('To get a notification when something waits on you:')}</p>
          <ol className="m-0 flex list-decimal flex-col gap-2 ps-5 text-[13px]">
            <li>{isIos() ? t('Tap Share in Safari, then Add to Home Screen.') : t('Open the browser menu, then Install app (or Add to Home screen).')}</li>
            <li>{t('Open Deir from the Home Screen, not from the browser.')}</li>
            <li>{t('In Settings, Notifications, turn on Notify this device, and allow notifications.')}</li>
          </ol>
          <p className="m-0 text-[13px] text-muted">
            {t('Notifications need an address the phone trusts. On iPhone, use the Tailscale code: it needs no certificate step. The Same Wi-Fi code works for notifications only after the Deir certificate is installed and trusted on the phone.')}
          </p>
          {/* A full load, so the dashboard starts with the phone's cookie. */}
          <a href="/" className={buttonVariants({ variant: 'primary' })}>
            {t('Open the office')}
          </a>
        </div>
      ) : (
        <p className="m-0 text-muted">{t('One moment…')}</p>
      )}
    </AuthLayout>
  );
}
