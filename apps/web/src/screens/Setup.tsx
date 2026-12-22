// Create the owner account (mockup: Setup.dc.html). Server mode, only while no account exists, with the
// one-time link that "deir office --mode server" prints (/setup?token=...).
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AuthLayout, AuthTitle, InfoPanel } from '../components/AuthLayout';
import { Button } from '../components/ui/button';
import { Field, FormMessage, Input } from '../components/ui/input';
import { MIN_PASSWORD, auth, errorMessage } from '../lib/api';
import { cn } from '../lib/cn';
import { paths } from '../lib/paths';
import { usePageToken } from '../hooks/usePageToken';
import { t } from '../lib/i18n';



const STEPS = ['Owner account', 'First organization', 'Runtimes'];

export default function Setup() {
  const { needsSetup, phase, refresh } = useAuth();
  const navigate = useNavigate();
  const token = usePageToken();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (phase === 'ready' && !needsSetup) navigate(paths.login(), { replace: true });
  }, [phase, needsSetup, navigate]);

  const mismatch = confirm.length > 0 && confirm !== password;
  const short = password.length > 0 && password.length < MIN_PASSWORD;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mismatch || short) return;
    setBusy(true);
    setError(null);
    try {
      await auth.setup({ token, name, email, password });
      await refresh();
      navigate(paths.addOrganization(), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <ol aria-label={t('Setup steps')} className="m-0 flex list-none flex-wrap items-center gap-x-[18px] gap-y-2.5 p-0">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === 0 ? 'step' : undefined} className={cn('flex items-center gap-2 text-[13px]', i === 0 ? 'font-semibold text-ink' : 'text-muted')}>
            <span
              className={cn(
                'flex size-6 items-center justify-center rounded-full border text-xs font-semibold',
                i === 0 ? 'border-lapis bg-lapis text-on-lapis' : 'border-line-strong bg-surface text-muted',
              )}
            >
              {i + 1}
            </span>
            {t(s)}
          </li>
        ))}
      </ol>
      <AuthTitle title={t('Create the owner account')}>
        {t('This server has no users yet. The first account becomes the Owner: it manages members, organizations and budgets.')}
      </AuthTitle>
      {!token ? (
        <FormMessage kind="error">
          {t('This page needs the one-time setup link that “deir office --mode server” printed in its terminal. Open that link, or restart the office to get a new one.')}
        </FormMessage>
      ) : null}
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <Field label={t('Full name')}>{({ id }) => <Input id={id} autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label={t('Email')} hint={t('Used to sign in and to receive approval requests.')}>
          {({ id, describedBy }) => (
            <Input id={id} type="email" autoComplete="email" placeholder="you@company.com" aria-describedby={describedBy} required value={email} onChange={(e) => setEmail(e.target.value)} />
          )}
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t('Password')} error={short ? t('At least {n} characters.', { n: MIN_PASSWORD }) : null}>
            {({ id, describedBy, invalid }) => (
              <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
            )}
          </Field>
          <Field label={t('Confirm password')} error={mismatch ? t('The two passwords differ.') : null}>
            {({ id, describedBy, invalid }) => (
              <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            )}
          </Field>
        </div>
        <span className="text-xs text-muted">{t('At least {n} characters.', { n: MIN_PASSWORD })}</span>
        <FormMessage kind="error">{error}</FormMessage>
        <Button type="submit" variant="primary" size="lg" disabled={busy || !token || !name || !email || !password || password !== confirm || short}>
          {busy ? t('Creating…') : t('Create owner account')}
        </Button>
      </form>
      <InfoPanel title={t('Shown once')}>{t('This screen shows only while the server has no users. After that, people get an account from the owner and a role in Team.')}</InfoPanel>
    </AuthLayout>
  );
}
