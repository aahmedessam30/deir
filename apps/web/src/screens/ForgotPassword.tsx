// Forgot password (mockup: ForgotPassword.dc.html). The office answers the same whether or not the
// account exists, and says how the link reaches you (email, or the owner runs "deir user reset-link").
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AuthLayout, AuthTitle, InfoPanel } from '../components/AuthLayout';
import { Button } from '../components/ui/button';
import { Field, FormMessage, Input } from '../components/ui/input';
import { auth, errorMessage } from '../lib/api';
import { paths } from '../lib/paths';
import { t } from '../lib/i18n';

export default function ForgotPassword() {
  const { user } = useAuth();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await auth.forgot(email);
      setSent(res.message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <Link to={user ? paths.profile() : paths.login()} className="text-[13px] font-semibold no-underline">
        {user ? t('Back to your profile') : t('Back to sign in')}
      </Link>
      <AuthTitle title={t('Forgot your password?')}>{t('Ask for a reset link. It works once and expires after 30 minutes.')}</AuthTitle>
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <Field label={t('Email')} hint={t('The email you sign in with.')}>
          {({ id, describedBy }) => (
            <Input id={id} type="email" autoComplete="username" placeholder="you@company.com" aria-describedby={describedBy} required value={email} onChange={(e) => setEmail(e.target.value)} />
          )}
        </Field>
        <FormMessage kind="error">{error}</FormMessage>
        <FormMessage kind="success">{sent}</FormMessage>
        <Button type="submit" variant="primary" size="lg" disabled={busy || !email}>
          {busy ? t('Sending…') : t('Send reset link')}
        </Button>
      </form>
      <div className="flex flex-col gap-2.5">
        <InfoPanel title={t('When email is set up')}>{t('Deir emails you a reset link. Check spam if it does not arrive in a few minutes.')}</InfoPanel>
        <InfoPanel title={t('When it is not')}>
          {t('No email is sent. Ask the workspace owner to run this on the computer that runs Deir, and send you the link:')}
          <code dir="ltr" className="mt-2 block rounded-lg border border-line bg-surface px-2.5 py-2 font-mono text-xs text-ink">deir user reset-link you@company.com</code>
        </InfoPanel>
      </div>
    </AuthLayout>
  );
}
