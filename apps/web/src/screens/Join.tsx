// Join an organization with an invite link (server mode): /join?token=... The link names the email and the
// role; the person picks a name and a password, and is signed in. It works once, for 7 days.
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AuthLayout, AuthTitle } from '../components/AuthLayout';
import { Button } from '../components/ui/button';
import { Field, FormMessage, Input } from '../components/ui/input';
import { usePageToken } from '../hooks/usePageToken';
import { MIN_PASSWORD, auth, errorMessage, type Role } from '../lib/api';
import { ROLE_LABELS } from '../lib/format';
import { t } from '../lib/i18n';
import { paths } from '../lib/paths';

export default function Join() {
  const token = usePageToken();
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [invite, setInvite] = useState<{ email: string; orgName: string; role: Role } | null>(null);
  const [problem, setProblem] = useState<string | null>(token ? null : t('This page needs the invite link someone sent you.'));
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    auth.invite(token).then(setInvite, (err: unknown) => setProblem(errorMessage(err)));
  }, [token]);

  const mismatch = confirm.length > 0 && confirm !== password;
  const short = password.length > 0 && password.length < MIN_PASSWORD;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mismatch || short) return;
    setBusy(true);
    setError(null);
    try {
      await auth.join({ token, name, password });
      await refresh();
      navigate(paths.home(), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <AuthTitle title={invite ? t('Join {org}', { org: invite.orgName }) : t('Join an organization')}>
        {invite ? t('You were invited as {role}. Choose a name and a password for {email}.', { role: t(ROLE_LABELS[invite.role]).toLowerCase(), email: invite.email }) : null}
      </AuthTitle>
      {problem ? <FormMessage kind="error">{problem}</FormMessage> : null}
      {invite ? (
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <Field label={t('Email')}>{({ id }) => <Input id={id} type="email" dir="ltr" value={invite.email} readOnly />}</Field>
          <Field label={t('Your name')}>{({ id }) => <Input id={id} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label={t('Password')} hint={t('At least {n} characters.', { n: MIN_PASSWORD })} error={short ? t('At least {n} characters.', { n: MIN_PASSWORD }) : null}>
            {({ id, describedBy, invalid }) => (
              <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
            )}
          </Field>
          <Field label={t('Confirm password')} error={mismatch ? t('The two passwords differ.') : null}>
            {({ id, describedBy, invalid }) => (
              <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            )}
          </Field>
          <FormMessage kind="error">{error}</FormMessage>
          <Button type="submit" variant="primary" size="lg" disabled={busy || !name.trim() || !password || password !== confirm || short}>
            {busy ? t('Creating account…') : t('Create account and join')}
          </Button>
        </form>
      ) : null}
      <p className="m-0 text-[13px] text-muted">{t('The link works once. If it has expired, ask the person who invited you for a new one.')}</p>
    </AuthLayout>
  );
}
