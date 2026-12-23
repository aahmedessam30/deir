// Team and members of an organization (mockup: Team.dc.html). Roles: owner, admin, approver, billing, member,
// viewer; the Roles card draws the office's own rule table (packages/core/src/permissions.ts).
// Anyone who can read the organization sees the list; owners (manage_members) add people, change roles
// and remove them. People without an account are invited (server mode): owners and admins make a one-time
// link to copy and send (admins never invite an owner); the office does not send email yet. The workspace
// owner makes reset links for people. /team?org=<id> opens one organization.
import { ScrollBox, Stepped } from '../components/ui/scroll';
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { ConfirmDialog } from '../components/ui/dialog';
import { Field, FormMessage, Select, Input } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { errorMessage, org as orgApi, ROLES, type Action, type Invite, type Member, type Role, type RoleRule } from '../lib/api';
import { dateTime, initials, ROLE_LABELS } from '../lib/format';
import { t, tp } from '../lib/i18n';
import { toast } from '../lib/toast';
import { paths } from '../lib/paths';
import { rich } from '../lib/rich';

/** The words for each action of the rule table, in the order the Roles card lists them. English; shown with t(). */
const ACTION_LABELS: Record<Action, string> = {
  read: 'Read dashboards, flows and spend',
  request_approval: 'Request approvals',
  edit_project: 'Edit projects',
  decide_gate: 'Decide approvals at gates',
  decide_approval: 'Decide other approvals (skills, stack, releases)',
  decide_budget: 'Approve budget raises',
  swap_capability: 'Swap skills',
  change_sync: 'Turn a project\'s sync on or off',
  manage_budget: 'Change budgets',
  invite_members: 'Invite people',
  see_team_devices: 'See and revoke the devices of people ranked no higher',
  manage_members: 'Manage members',
  manage_org: 'Manage the organization, staffing and sessions',
};
/** The roles the Add a member form offers, the usual one first. */
const ADD_ROLES: Role[] = ['member', 'viewer', 'approver', 'billing', 'admin', 'owner'];

export default function Team() {
  const [params, setParams] = useSearchParams();
  const companies = useApi(() => orgApi.list(), []);
  const list = companies.data ?? [];
  const selected = params.get('org') ?? list[0]?.id ?? '';
  const company = list.find((c) => c.id === selected);
  const members = useApi(selected ? () => orgApi.members(selected) : null, [selected]);
  const { mode, user } = useAuth();
  const server = mode === 'server';
  // Refused (403) for people who may not invite: then there is no invite card.
  const invites = useApi(server && selected ? () => orgApi.invites(selected) : null, [selected, server]);

  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Organizations'), to: paths.home() }, ...(company ? [{ label: company.name || company.id, to: paths.org(company.id) }] : []), { label: t('Team') }]}
        title={t('Team and members')}
        description={company ? t('People who can open {org} in Deir, and what each of them may decide.', { org: company.name || company.id }) : t('People who can open each organization in Deir, and what each of them may decide.')}
        actions={
          list.length > 1 ? (
            <div className="min-w-[220px]">
              <Field label={t('Organization')}>
                {({ id }) => (
                  <Select id={id} value={selected} onChange={(e) => setParams({ org: e.target.value }, { replace: true })}>
                    {list.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name || c.id}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          ) : undefined
        }
      />
      {companies.error ? <FormMessage kind="error">{companies.error}</FormMessage> : null}
      {companies.data && !list.length ? (
        <Card>
          <CardHeader title={t('No organization yet')} note={t('Members belong to an organization. Add one first.')} />
          <div>
            <ButtonLink to={paths.addOrganization()} variant="primary">
              {t('Add organization')}
            </ButtonLink>
          </div>
        </Card>
      ) : null}
      {selected ? (
        <Members
          key={selected}
          org={selected}
          orgName={company?.name || selected}
          members={members.data?.members}
          canManage={members.data?.canManage ?? false}
          canResetLinks={server && !!user?.workspaceOwner}
          error={members.error}
          reload={members.reload}
        />
      ) : null}
      {selected && invites.data ? (
        <Invites key={`invites-${selected}`} org={selected} orgName={company?.name || selected} roles={invites.data.roles} invites={invites.data.invites} reload={invites.reload} />
      ) : null}
      {selected && members.data?.canManage ? <AddMember key={selected} org={selected} orgName={company?.name || selected} onAdded={members.reload} /> : null}
      {/* Six roles side by side need the full width. */}
      {members.data?.roleTable ? <RolesCard table={members.data.roleTable} /> : null}
    </>
  );
}

function Members({
  org,
  orgName,
  members,
  canManage,
  canResetLinks,
  error,
  reload,
}: {
  org: string;
  orgName: string;
  members: Member[] | undefined;
  canManage: boolean;
  canResetLinks: boolean;
  error: string | null;
  reload: () => void;
}) {
  const { user } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [resetFor, setResetFor] = useState<{ email: string; link: string; expiresAt: string } | null>(null);

  async function resetLink(m: Member) {
    setBusy(m.userId);
    try {
      setResetFor(await orgApi.resetLink(m.userId));
    } catch (err) {
      toast({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  async function changeRole(m: Member, role: Role) {
    setBusy(m.userId);
    try {
      await orgApi.setMember(org, { userId: m.userId }, role);
      toast({ kind: 'success', text: t('{name} is now {role} of {org}.', { name: m.name, role: t(ROLE_LABELS[role]).toLowerCase(), org: orgName }) });
      reload();
    } catch (err) {
      toast({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  async function remove(m: Member) {
    setBusy(m.userId);
    try {
      await orgApi.removeMember(org, m.userId);
      setRemoving(null);
      reload();
    } catch (err) {
      toast({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  const count = members?.length ?? 0;
  return (
    <Card>
      <CardHeader title={t('Members')} note={members ? tp(count, '{n} person in {org}', '{n} people in {org}', { org: orgName }) : t('Loading…')} />
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      {resetFor ? (
        <div className="flex flex-col gap-2">
          <FormMessage kind="success">{t('Reset link for {email}. Send it yourself; it works once, until {time}.', { email: resetFor.email, time: dateTime(resetFor.expiresAt) })}</FormMessage>
          <LinkBox link={resetFor.link} />
        </div>
      ) : null}
      <ScrollBox size="table" table className="-mx-5  border-t border-line">
        <table className="data-table min-w-[640px]">
          <thead>
            <tr>
              <th scope="col">{t('Member')}</th>
              <th scope="col">{t('Role')}</th>
              <th scope="col">{t('Actions')}</th>
            </tr>
          </thead>
          <tbody>
            <Stepped items={members ?? []} as="tr">{(m) => {
              const you = m.userId === user?.id;
              const locked = !canManage || !!m.workspaceOwner;
              return (
                <tr key={m.userId}>
                  <th scope="row">
                    <div className="flex items-center gap-3">
                      <span aria-hidden="true" className="flex size-9 flex-none items-center justify-center rounded-full bg-band text-[13px] font-semibold text-ink">
                        {initials(m.name || m.email)}
                      </span>
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-semibold">
                          {m.name} {you ? <span className="font-normal text-muted">{t('(you)')}</span> : null}
                        </span>
                        <span className="text-xs text-muted">{m.email || m.userId}</span>
                      </div>
                    </div>
                  </th>
                  <td>
                    <label className="sr-only" htmlFor={`role-${m.userId}`}>
                      {t('Role of {name}', { name: m.name })}
                    </label>
                    <Select
                      id={`role-${m.userId}`}
                      className="h-9 w-auto min-w-[120px] text-[13px]"
                      value={m.role}
                      disabled={locked || busy !== null}
                      onChange={(e) => void changeRole(m, e.target.value as Role)}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {t(ROLE_LABELS[r])}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td>
                    <div className="flex flex-wrap items-center gap-2">
                    {canResetLinks && !you ? (
                      <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void resetLink(m)}>
                        {t('Reset link')}
                      </Button>
                    ) : null}
                    {m.workspaceOwner ? (
                      <Badge>{t("Workspace owner, can't be removed")}</Badge>
                    ) : canManage ? (
                      <Button size="sm" variant="danger" disabled={busy !== null} onClick={() => setRemoving(m)}>
                        {t('Remove')}
                      </Button>
                    ) : (
                      <span className="text-xs text-muted">{t('Only owners change members')}</span>
                    )}
                    </div>
                  </td>
                </tr>
              );
            }}</Stepped>
            {members && !members.length ? (
              <tr>
                <td colSpan={3} className="text-muted">
                  {t('No members yet.')}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </ScrollBox>
      <ConfirmDialog
        open={removing !== null}
        title={t('Remove {name} from {org}?', { name: removing?.name ?? '', org: orgName })}
        confirmLabel={t('Remove')}
        busy={busy !== null}
        onConfirm={() => removing && void remove(removing)}
        onClose={() => setRemoving(null)}
      >
        {t('They lose their role in {org}. Their account stays, and roles they have on single projects stay too.', { org: orgName })}
      </ConfirmDialog>
    </Card>
  );
}

function AddMember({ org, orgName, onAdded }: { org: string; orgName: string; onAdded: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const m = await orgApi.setMember(org, { email: email.trim() }, role);
      toast({ kind: 'success', text: t('{name} is now {role} of {org}.', { name: m.name, role: t(ROLE_LABELS[m.role]).toLowerCase(), org: orgName }) });
      setEmail('');
      onAdded();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title={t('Add a member')} note={t('Give a person with a Deir account a role in {org}.', { org: orgName })} />
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-4">
          <Field label={t('Email')}>
            {({ id }) => <Input id={id} type="email" dir="ltr" placeholder="name@company.com" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label={t('Role')}>
            {({ id }) => (
              <Select id={id} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {ADD_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {t(ROLE_LABELS[r])}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
        <div>
          <Button type="submit" variant="primary" disabled={busy || !email.trim()}>
            {busy ? t('Adding…') : t('Add member')}
          </Button>
        </div>
      </form>
      <p className="m-0 border-t border-dashed border-line pt-3 text-xs text-muted">
        {rich(t('The person needs an account first: invite them above, or the workspace owner creates it with {command} in a terminal. Members join {org} only; add them to other organizations separately.', { org: orgName }), {
          command: <code dir="ltr" className="font-mono">deir user add --email …</code>,
        })}
      </p>
    </Card>
  );
}

/** A link to copy and send by any channel (an invite or a reset link). */
function LinkBox({ link }: { link: string }) {
  const [copied, setCopied] = useState<boolean | 'failed'>(false);
  return (
    <div className="flex items-center gap-2">
      <Input readOnly dir="ltr" aria-label={t('Link')} value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12.5px]" />
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          if (!navigator.clipboard) return setCopied('failed');
          navigator.clipboard.writeText(link).then(
            () => setCopied(true),
            () => setCopied('failed'),
          );
        }}
      >
        {copied === true ? t('Copied') : t('Copy')}
      </Button>
      {copied === 'failed' ? <span role="status" className="text-xs text-ochre">{t('Copy failed: select the link and copy it yourself.')}</span> : null}
    </div>
  );
}

function Invites({ org, orgName, roles, invites, reload }: { org: string; orgName: string; roles: Role[]; invites: Invite[]; reload: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ email: string; link: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMade(null);
    try {
      const res = await orgApi.invite(org, email.trim(), role);
      setMade({ email: res.invite.email, link: res.link });
      setEmail('');
      reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(i: Invite) {
    setBusy(true);
    setError(null);
    try {
      await orgApi.revokeInvite(org, i.id);
      reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title={t('Invite a person')} note={t('For someone without a Deir account. The link joins {org} with the role you pick; it works once, for 7 days.', { org: orgName })} />
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-4">
          <Field label={t('Email')}>
            {({ id }) => <Input id={id} type="email" dir="ltr" placeholder="name@company.com" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label={t('Role')}>
            {({ id }) => (
              <Select id={id} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {t(ROLE_LABELS[r])}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        {made ? (
          <div className="flex flex-col gap-2">
            <FormMessage kind="success">{t('Invite ready for {email}. Copy the link and send it yourself: the office does not send email yet.', { email: made.email })}</FormMessage>
            <LinkBox link={made.link} />
          </div>
        ) : null}
        <div>
          <Button type="submit" variant="primary" disabled={busy || !email.trim()}>
            {busy ? t('Making the link…') : t('Make invite link')}
          </Button>
        </div>
      </form>
      {invites.length ? (
        <ScrollBox size="table" table className="-mx-5  border-t border-line">
          <table className="data-table min-w-[560px]">
            <thead>
              <tr>
                <th scope="col">{t('Open invites')}</th>
                <th scope="col">{t('Role')}</th>
                <th scope="col">{t('Expires')}</th>
                <th scope="col">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {invites.map((i) => (
                <tr key={i.id}>
                  <th scope="row" dir="ltr" className="text-start">
                    {i.email}
                  </th>
                  <td>{t(ROLE_LABELS[i.role])}</td>
                  <td className="text-muted">{dateTime(i.expiresAt)}</td>
                  <td>
                    {roles.includes(i.role) ? (
                      <Button size="sm" variant="danger" disabled={busy} onClick={() => void withdraw(i)}>
                        {t('Withdraw')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollBox>
      ) : (
        <p className="m-0 text-xs text-muted">{t('No open invites.')}</p>
      )}
    </Card>
  );
}

function RolesCard({ table }: { table: RoleRule[] }) {
  const order = [...table].sort((a, b) => a.rank - b.rank);
  const actions = (Object.keys(ACTION_LABELS) as Action[]).filter((a) => order.some((r) => r.actions.includes(a)));
  return (
    <Card>
      <CardHeader title={t('Roles')} note={t('What each role may do. A role on one project adds to the organization role.')} />
      <ScrollBox size="feed" table className="-mx-5  border-y border-line">
        <table className="data-table min-w-[640px]">
          <thead>
            <tr>
              <th scope="col">{t('Permission')}</th>
              {order.map((r) => (
                <th key={r.role} scope="col">
                  {t(ROLE_LABELS[r.role])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {actions.map((a) => (
              <tr key={a}>
                <th scope="row">{t(ACTION_LABELS[a])}</th>
                {order.map((r) => {
                  const yes = r.actions.includes(a);
                  return (
                    <td key={r.role} className={yes ? 'text-malachite' : 'text-muted'}>
                      <span aria-hidden="true">{yes ? '✓' : '–'}</span>
                      <span className="sr-only">{yes ? t('Yes') : t('No')}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollBox>
      <p className="m-0 text-xs text-muted">{t('Agents never get a human role. Their approvals always come from a person.')}</p>
    </Card>
  );
}
