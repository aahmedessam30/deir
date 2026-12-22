// Sign in (mockup: Login.dc.html). Server mode only: local mode opens straight to the dashboard.
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AuthLayout, AuthTitle, InfoPanel } from '../components/AuthLayout';
import { Icon } from '../components/icons';
import { Button } from '../components/ui/button';
import { Field, FormMessage, Input } from '../components/ui/input';
import { auth, errorMessage } from '../lib/api';
import { paths } from '../lib/paths';
import { t } from '../lib/i18n';
import { rich } from '../lib/rich';

/** Only same-app paths are followed after sign-in (never another site). */
function safeFrom(state: unknown): string {
  const from = state && typeof state === 'object' && 'from' in state ? (state as { from: unknown }).from : null;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.startsWith('/login') ? from : paths.home();
}

export default function Login() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await auth.login(email, password);
      await refresh();
      navigate(safeFrom(location.state), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <AuthTitle title={t('Sign in')}>{t('Use the account your owner invited you with.')}</AuthTitle>
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <Field label={t('Email')}>
          {({ id }) => (
            <Input id={id} type="email" autoComplete="username" placeholder="you@company.com" required value={email} onChange={(e) => setEmail(e.target.value)} />
          )}
        </Field>
        <Field
          label={t('Password')}
          aside={
            <Link to={paths.forgot()} className="no-underline">
              {t('Forgot password?')}
            </Link>
          }
        >
          {({ id }) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <FormMessage kind="error">{error}</FormMessage>
        <Button type="submit" variant="primary" size="lg" disabled={busy || !email || !password}>
          {busy ? t('Signing in…') : t('Sign in')}
        </Button>
        <p className="m-0 text-xs text-muted">{t('You stay signed in on this device for 7 days, or until you sign out.')}</p>
      </form>
      <InfoPanel title={t('Local mode: no sign-in on your own computer')} icon={<Icon name="lock" size={20} className="flex-none text-lapis" />}>
        {rich(t('When Deir runs on your own machine ({command}) it opens straight to the dashboard. Sign-in only applies in server mode, when your team reaches Deir over the network.'), {
          command: <code dir="ltr" className="font-mono">deir office</code>,
        })}
      </InfoPanel>
    </AuthLayout>
  );
}
