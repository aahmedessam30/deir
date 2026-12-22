// Choose a new password with a reset link (mockup: ResetPassword.dc.html): /reset?token=...
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AuthLayout, AuthTitle } from '../components/AuthLayout';
import { Button, ButtonLink } from '../components/ui/button';
import { Field, FormMessage, Input } from '../components/ui/input';
import { usePageToken } from '../hooks/usePageToken';
import { MIN_PASSWORD, auth, errorMessage } from '../lib/api';
import { paths } from '../lib/paths';
import { t } from '../lib/i18n';


export default function ResetPassword() {
  const token = usePageToken();
  const { refresh } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const mismatch = confirm.length > 0 && confirm !== password;
  const short = password.length > 0 && password.length < MIN_PASSWORD;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mismatch || short) return;
    setBusy(true);
    setError(null);
    try {
      const res = await auth.reset(token, password);
      setDone(res.email);
      // Every session of the account ended, this one too if it was the same account.
      void refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthLayout>
        <AuthTitle title={t('Password changed')}>{t('The password of {email} is changed, and every session of the account was signed out.', { email: done })}</AuthTitle>
        <ButtonLink to={paths.login()} variant="primary" size="lg">
          {t('Sign in')}
        </ButtonLink>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <AuthTitle title={t('Choose a new password')}>{t('For the account this reset link was sent to. The link works once.')}</AuthTitle>
      {!token ? (
        <FormMessage kind="error">
          {t('This page needs the reset link from your email or from the workspace owner.')} <Link to={paths.forgot()}>{t('Ask for a new link')}</Link>
        </FormMessage>
      ) : null}
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <Field label={t('New password')} hint={t('At least {n} characters.', { n: MIN_PASSWORD })} error={short ? t('At least {n} characters.', { n: MIN_PASSWORD }) : null}>
          {({ id, describedBy, invalid }) => (
            <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
          )}
        </Field>
        <Field label={t('Confirm new password')} error={mismatch ? t('The two passwords differ.') : null}>
          {({ id, describedBy, invalid }) => (
            <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          )}
        </Field>
        <FormMessage kind="error">{error}</FormMessage>
        <Button type="submit" variant="primary" size="lg" disabled={busy || !token || !password || password !== confirm || short}>
          {busy ? t('Saving…') : t('Set new password')}
        </Button>
      </form>
      <p className="m-0 text-[13px] text-muted">{t('Saving signs you out on every device. Sign in again with the new password.')}</p>
    </AuthLayout>
  );
}
