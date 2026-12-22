// /pair on the phone: the QR code opened this page with the one-time code in the fragment (#code=...), which
// the browser never sends; the page posts it once, the office answers with the phone's cookie, and the
// dashboard opens.
import { useEffect, useRef, useState } from 'react';
import { AuthLayout, AuthTitle } from '../components/AuthLayout';
import { share } from '../components/share/api';
import { ButtonLink } from '../components/ui/button';
import { FormMessage } from '../components/ui/input';
import { errorMessage } from '../lib/api';
import { t } from '../lib/i18n';

export default function SharePair() {
  const [error, setError] = useState<string | null>(null);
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
      () => {
        // A full load, so the dashboard starts with the phone's cookie.
        window.location.replace('/');
      },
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
      ) : (
        <p className="m-0 text-muted">{t('One moment…')}</p>
      )}
    </AuthLayout>
  );
}
