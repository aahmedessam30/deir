// Your own account (mockup: Profile.dc.html). Server mode: personal details, password, active sessions.
// Local mode: the person at this computer is the workspace owner and has no account, so the page shows
// their organizations, decisions, spend and agent runtimes instead.
import { ScrollBox, Stepped } from '../components/ui/scroll';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AgentVoice } from '../components/AgentVoice';
import { LanguageToggle } from '../components/LanguageToggle';
import { PageHeader } from '../components/PageHeader';
import { ThemeToggle } from '../components/ThemeToggle';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardHeader, CardRow } from '../components/ui/card';
import { ConfirmDialog } from '../components/ui/dialog';
import { Field, FormMessage, Input } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { workApi } from '../components/work/api';
import { approvalKindLabel, EmptyState, ErrorState, OrgCartouche, StatGrid, StatTile, usd, whereLabel } from '../components/work/ui';
import { MIN_PASSWORD, account, errorMessage, workspace, type PublicUser, type SessionInfo } from '../lib/api';
import { dateTime, describeUserAgent, displayName, initials, relativeTime, ROLE_LABELS } from '../lib/format';
import { ProfileCard } from '../components/ProfileCard';
import { UserAvatar } from '../components/UserAvatar';
import { formatNumber, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { rich } from '../lib/rich';


export default function Profile() {
  const { mode, user } = useAuth();
  return (
    <>
      <PageHeader crumbs={[{ label: t('Workspace'), to: paths.home() }, { label: t('Profile') }]} title={t('Profile')} description={t('Your own account. Organization roles are set in Team.')} />
      {mode === 'local' ? <LocalProfile name={user?.name ?? ''} /> : <ServerProfile />}
    </>
  );
}

/** Product names stay as they are; "Other agents via AGENTS.md" is translated where shown. */
const RUNTIME_NAMES: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', generic: 'Other agents via AGENTS.md' };

/**
 * Local mode: the person at this computer is the workspace owner. There is no account to edit, so the page
 * shows what is theirs: the organizations they own, their decisions, the spend, and where their agents run.
 */
function LocalProfile({ name }: { name: string }) {
  const { user } = useAuth();
  const summary = useApi(() => workspace.summary(), []);
  const home = useApi(() => workApi.home(), []);
  const settings = useApi(() => workApi.settings(), []);
  const approved = useApi(() => workApi.approvals('approved'), []);
  const rejected = useApi(() => workApi.approvals('rejected'), []);
  const s = summary.data;
  const decided = [...(approved.data ?? []), ...(rejected.data ?? [])].sort((a, b) => (b.decided_at ?? '').localeCompare(a.decided_at ?? ''));
  const decisionsLoaded = approved.data !== undefined && rejected.data !== undefined;

  return (
    <>
      <ProfileCard />
      {summary.error && !s ? <ErrorState message={summary.error} onRetry={summary.reload} /> : null}
      <StatGrid label={t('You at a glance')}>
        <StatTile label={t('Organizations')} value={s ? formatNumber(s.organizations.length) : '…'} note={s ? t('You own {n}', { n: formatNumber(s.organizations.filter((o) => o.role === 'owner').length) }) : undefined} />
        <StatTile label={t('Projects')} value={s ? formatNumber(s.projects.total) : '…'} note={s ? (s.projects.not_cloned ? t('{cloned} on this computer, {missing} not cloned', { cloned: formatNumber(s.projects.cloned), missing: formatNumber(s.projects.not_cloned) }) : t('{cloned} on this computer', { cloned: formatNumber(s.projects.cloned) })) : undefined} />
        <StatTile label={t('Waiting on you')} tone={s?.approvals.pending ? 'waiting' : 'neutral'} value={s ? formatNumber(s.approvals.pending) : '…'} note={t('Open approvals')} to={paths.approvals()} />
        <StatTile
          label={t('Decisions made')}
          tone={decided.length ? 'done' : 'neutral'}
          value={decisionsLoaded ? formatNumber(decided.length) : '…'}
          note={decisionsLoaded ? t('{approved} approved, {rejected} rejected', { approved: formatNumber(approved.data?.length ?? 0), rejected: formatNumber(rejected.data?.length ?? 0) }) : undefined}
        />
        <StatTile label={t('Spend this month')} value={home.data ? usd(home.data.stats.spend_month_usd) : '…'} note={home.data ? t('{amount} today', { amount: usd(home.data.stats.spend_today_usd) }) : undefined} to={paths.budget()} />
      </StatGrid>

      <CardRow min={460}>
        <Card>
          <CardHeader title={t('You on this computer')} note={t('Local mode: no sign-in, no password.')} />
          <div className="flex items-center gap-4">
            <UserAvatar name={name} color={user?.color} size={72} />
            <div className="flex min-w-0 flex-col gap-1">
              <span className="font-semibold"><bdi>{displayName(name)}</bdi></span>
              <span className="text-[13px] text-muted">{t('Workspace owner: you own every organization and project on this install.')}</span>
            </div>
          </div>
          <dl className="m-0 grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
            <dt className="text-muted">{t('Mode')}</dt>
            <dd className="m-0">
              <Badge tone="action">{t('On this computer')}</Badge>
            </dd>
            <dt className="text-muted">{t('Office address')}</dt>
            <dd className="m-0 font-mono text-xs text-ink-2"><span dir="ltr">{window.location.host}</span></dd>
            <dt className="text-muted">{t('Done this week')}</dt>
            <dd className="m-0">{home.data ? tp(home.data.stats.done_this_week, '{n} item', '{n} items') : '…'}</dd>
            <dt className="text-muted">{t('Agents working now')}</dt>
            <dd className="m-0">{home.data ? formatNumber(home.data.stats.agents_working) : '…'}</dd>
          </dl>
          <p className="m-0 mt-auto text-[13px] text-muted">
            {rich(t('Accounts, passwords and sessions exist in server mode ({command}), when your team reaches Deir over the network.'), {
              command: <code dir="ltr" className="font-mono">deir office --mode server</code>,
            })}
          </p>
        </Card>

        <Card>
          <CardHeader title={t('Your organizations')} note={s ? t('{projects} in organizations, {standalone} standalone', { projects: tp(s.projects.in_organizations, '{n} project', '{n} projects'), standalone: formatNumber(s.projects.standalone) }) : undefined} action={<Link to={paths.addOrganization()} className="text-[13px] font-semibold no-underline">{t('Add organization')}</Link>} />
          {s && !s.organizations.length ? <EmptyState title={t('No organizations yet')}>{t('Add one, or import a workspace file with')} <code dir="ltr">deir workspace import</code>.</EmptyState> : null}
          <ScrollBox size="short" label={t('Your organizations, scrolls')} bleed>
          <ul className="m-0 flex list-none flex-col p-0">
            {s?.organizations.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-3 border-t border-line py-2.5">
                <OrgCartouche name={o.name} size="md" />
                <span className="text-[13px] text-muted">{tp(o.projects, '{n} project', '{n} projects')}</span>
                <span className="ms-auto flex items-center gap-3">
                  {o.role ? <Badge>{t(ROLE_LABELS[o.role])}</Badge> : null}
                  <Link to={paths.org(o.id)} className="whitespace-nowrap text-[13px] font-semibold no-underline">
                    {t('Open')}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
          </ScrollBox>
        </Card>
      </CardRow>

      <CardRow min={460}>
        <Card>
          <CardHeader title={t('Your recent decisions')} note={t('Gates, stacks, skills and budgets you approved or rejected.')} action={<Link to={paths.approvals()} className="text-[13px] font-semibold no-underline">{t('All approvals')}</Link>} />
          {approved.error || rejected.error ? <FormMessage kind="error">{approved.error ?? rejected.error}</FormMessage> : null}
          {decisionsLoaded && !decided.length ? <EmptyState title={t('No decisions yet')}>{t('When an agent asks for an approval, your answer shows up here.')}</EmptyState> : null}
          <ul className="m-0 flex list-none flex-col p-0">
            {decided.slice(0, 6).map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-2.5">
                <Badge tone={a.status === 'approved' ? 'done' : 'danger'}>{a.status === 'approved' ? t('Approved') : t('Rejected')}</Badge>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-semibold">{a.title}</span>
                  <span className="text-xs text-muted">
                    {approvalKindLabel(a)} · {whereLabel(a.org_name, a.project)}
                  </span>
                </div>
                {a.decided_at ? (
                  <span className="text-xs text-muted" title={dateTime(a.decided_at)}>
                    {relativeTime(a.decided_at)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardHeader title={t('Where your agents run')} note={t("The runtimes your organizations' agents use.")} action={<Link to={paths.settings()} className="text-[13px] font-semibold no-underline">{t('Settings')}</Link>} />
          {settings.error && !settings.data ? <FormMessage kind="error">{settings.error}</FormMessage> : null}
          <ul className="m-0 flex list-none flex-col p-0">
            {settings.data?.runtimes.map((r) => {
              const orgs = [...new Set(r.agents.map((a) => a.org_name))];
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-3 border-t border-line py-2.5">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-semibold">{RUNTIME_NAMES[r.id] ? t(RUNTIME_NAMES[r.id]) : r.id}</span>
                    <span className="text-xs text-muted">{orgs.length ? orgs.join(t(', ')) : t('No agent uses it yet')}</span>
                  </div>
                  <Badge className="ms-auto" tone={r.agents.length ? 'live' : 'neutral'}>
                    {tp(r.agents.length, '{n} agent', '{n} agents')}
                  </Badge>
                </li>
              );
            })}
          </ul>
        </Card>
      </CardRow>

      <Appearance />
    </>
  );
}

function Appearance() {
  const { mode, user } = useAuth();
  return (
    <Card>
      <CardHeader title={t('Appearance and language')} note={t('Remembered on this device.')} />
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[13px] text-ink-2">{t('Theme: system, light or dark')}</span>
        <ThemeToggle className="ms-auto" />
      </div>
      {mode === 'local' ? null : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[13px] text-ink-2">{t('Dashboard language (Arabic is right to left)')}</span>
            <LanguageToggle className="ms-auto" />
          </div>
          <div className="border-t border-line pt-4">
            <AgentVoice canEdit={Boolean(user?.workspaceOwner)} />
          </div>
        </>
      )}
    </Card>
  );
}

function Avatar({ name, size = 72 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.round(size / 3) }}
      className="flex flex-none items-center justify-center rounded-full bg-gold font-semibold text-on-gold"
    >
      {initials(name)}
    </span>
  );
}

function ServerProfile() {
  const profile = useApi(() => account.profile(), []);
  const sessions = useApi(() => account.sessions(), []);
  return (
    <>
      {profile.error ? <FormMessage kind="error">{profile.error}</FormMessage> : null}
      <CardRow min={480}>
        {profile.data ? <Details key={profile.data.user.id} user={profile.data.user} owner={profile.data.workspaceOwner} onSaved={profile.reload} /> : <Card aria-busy="true" className="min-h-48" />}
        <PasswordCard onChanged={sessions.reload} />
      </CardRow>
      <Sessions sessions={sessions.data?.sessions} error={sessions.error} reload={sessions.reload} />
      <CardRow min={480}>
        <Card>
          <CardHeader title={t('Security')} note={t('More ways to protect your account.')} />
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-semibold">{t('Two-factor authentication')}</span>
              <span className="text-[13px] text-muted">{t('A code from an authenticator app at sign-in.')}</span>
            </div>
            <Badge className="ms-auto">{t('Coming later')}</Badge>
          </div>
        </Card>
        <Appearance />
      </CardRow>
    </>
  );
}

function Details({ user, owner, onSaved }: { user: PublicUser; owner: boolean; onSaved: () => void }) {
  const { refresh } = useAuth();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const changed = name.trim() !== user.name || email.trim().toLowerCase() !== user.email;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await account.updateProfile({ name: name.trim(), email: email.trim() });
      setMsg({ kind: 'success', text: t('Saved.') });
      onSaved();
      void refresh();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title={t('Personal details')} note={t('Shown on every approval you make and in the activity feed.')} />
      <div className="flex items-center gap-4">
        <Avatar name={name || user.name} />
        <div className="flex flex-col gap-1">
          <span className="font-semibold">{user.name}</span>
          <span className="text-[13px] text-muted">
            {owner ? t('Workspace owner') : t('Member')} · {t('since {date}', { date: dateTime(user.createdAt) })}
          </span>
        </div>
      </div>
      <form className="flex flex-col gap-4" onSubmit={(e) => void save(e)} noValidate>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-4">
          <Field label={t('Full name')}>{({ id }) => <Input id={id} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label={t('Email')} hint={t('You sign in with it.')}>
            {({ id, describedBy }) => <Input id={id} type="email" dir="ltr" autoComplete="email" aria-describedby={describedBy} value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
        </div>
        {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
        <div>
          <Button type="submit" variant="primary" disabled={busy || !changed || !name.trim() || !email.trim()}>
            {busy ? t('Saving…') : t('Save changes')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function PasswordCard({ onChanged }: { onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const mismatch = confirm.length > 0 && confirm !== next;
  const short = next.length > 0 && next.length < MIN_PASSWORD;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mismatch || short) return;
    setBusy(true);
    setMsg(null);
    try {
      await account.changePassword(current, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      setMsg({ kind: 'success', text: t('Password changed. Your other sessions were signed out.') });
      onChanged();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title={t('Password')} note={t('Changing it signs out your other sessions.')} />
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <Field label={t('Current password')}>
          {({ id }) => <Input id={id} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
        </Field>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-4">
          <Field label={t('New password')} hint={t('At least {n} characters.', { n: formatNumber(MIN_PASSWORD) })} error={short ? t('At least {n} characters.', { n: formatNumber(MIN_PASSWORD) }) : null}>
            {({ id, describedBy, invalid }) => (
              <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={next} onChange={(e) => setNext(e.target.value)} />
            )}
          </Field>
          <Field label={t('Confirm new password')} error={mismatch ? t('The two passwords differ.') : null}>
            {({ id, describedBy, invalid }) => (
              <Input id={id} type="password" autoComplete="new-password" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            )}
          </Field>
        </div>
        {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" variant="primary" disabled={busy || !current || !next || next !== confirm || short}>
            {busy ? t('Changing…') : t('Change password')}
          </Button>
          <Link to={paths.forgot()} className="text-[13px] font-semibold no-underline">
            {t('Forgot your current password?')}
          </Link>
        </div>
      </form>
    </Card>
  );
}

function Sessions({ sessions, error, reload }: { sessions: SessionInfo[] | undefined; error: string | null; reload: () => void }) {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const others = sessions?.filter((s) => !s.current).length ?? 0;

  async function revoke(s: SessionInfo) {
    setBusy(s.id);
    setMsg(null);
    try {
      const res = await account.revokeSession(s.id);
      if (res.signedOut) {
        await refresh();
        navigate(paths.login(), { replace: true });
        return;
      }
      reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  async function revokeOthers() {
    setBusy('others');
    setMsg(null);
    try {
      const res = await account.revokeOtherSessions();
      setMsg({ kind: 'success', text: res.message });
      reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
      setConfirmAll(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title={t('Active sessions')}
        note={t('Where your account is signed in right now.')}
        action={
          <Button size="sm" disabled={!others || busy !== null} onClick={() => setConfirmAll(true)}>
            {t('Sign out other sessions')}
          </Button>
        }
      />
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
      <ScrollBox size="table" table className="-mx-5  border-t border-line">
        <table className="data-table min-w-[640px]">
          <thead>
            <tr>
              <th scope="col">{t('Device')}</th>
              <th scope="col">{t('Address')}</th>
              <th scope="col">{t('Signed in')}</th>
              <th scope="col">{t('Action')}</th>
            </tr>
          </thead>
          <tbody>
            <Stepped items={sessions ?? []} as="tr">{(s) => (
              <tr key={s.id}>
                <th scope="row">
                  <div className="flex flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 font-semibold">
                      {describeUserAgent(s.userAgent)}
                      {s.current ? <Badge tone="action">{t('This session')}</Badge> : null}
                    </span>
                    <span className="text-xs text-muted">{t('Expires {when}', { when: relativeTime(s.expiresAt) })}</span>
                  </div>
                </th>
                <td className="font-mono text-xs text-ink-2">{s.ip ? <span dir="ltr">{s.ip}</span> : t('unknown')}</td>
                <td title={dateTime(s.createdAt)} className="text-ink-2">
                  {relativeTime(s.createdAt)}
                </td>
                <td>
                  <Button size="sm" variant={s.current ? 'secondary' : 'danger'} disabled={busy !== null} onClick={() => void revoke(s)}>
                    {s.current ? t('Sign out here') : t('Sign out')}
                  </Button>
                </td>
              </tr>
            )}</Stepped>
            {sessions && !sessions.length ? (
              <tr>
                <td colSpan={4} className="text-muted">
                  {t('No sessions.')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </ScrollBox>
      <ConfirmDialog
        open={confirmAll}
        title={t('Sign out your other sessions?')}
        confirmLabel={t('Sign them out')}
        busy={busy === 'others'}
        onConfirm={() => void revokeOthers()}
        onClose={() => setConfirmAll(false)}
      >
        {t('Every device where your account is signed in, except this one, has to sign in again.')}
      </ConfirmDialog>
    </Card>
  );
}
