// One organization (mockup: Organization.dc.html): its departments and agents (who is working now, who
// is switched off), its projects, and its budget (Unlimited unless a limit is set; owners can change it
// here). The agents use the project page's cards: Horus alone on top, each department in its office
// colour, with how many projects each agent is in. Owners switch departments and single agents on and off
// for every project here. Refreshes on live events.
import { ScrollBox } from '../components/ui/scroll';
import { ExternalLink, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { workApi, type OrgAgent, type OrgOverviewData, type ProjectView } from '../components/work/api';
import { BudgetDialog } from '../components/work/BudgetEditor';
import { DepartmentMark, NoAgents } from '../components/agents/Department';
import { AgentGrid, AgentTile, LeadCard, useDepartmentColour, type AgentStatus } from '../components/agents/AgentCard';
import { budgetLabel, EmptyState, ErrorState, LoadingState, Meter, usd, usdShort, useLiveReload } from '../components/work/ui';
import { PageHeader } from '../components/PageHeader';
import { PhoneNote } from '../components/PhoneNote';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Card, CardHeader, CardRow } from '../components/ui/card';
import { ConfirmDialog } from '../components/ui/dialog';
import { Switch } from '../components/ui/switch';
import { useApi } from '../hooks/useApi';
import { departmentAnchor, useDepartmentLink } from '../hooks/useDepartmentLink';
import { errorMessage } from '../lib/api';
import { toast } from '../lib/toast';
import { LEAD_DEPARTMENTS } from '../office/floor-config';
import { departmentName } from '../lib/department-name';
import { formatNumber, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { useAuth } from '../auth/AuthProvider';


export default function Organization() {
  const { org = '' } = useParams();
  const { mode, phone } = useAuth();
  const { data, error, loading, reload } = useApi(() => workApi.orgOverview(org), [org]);
  useLiveReload(reload, (e) => e.company === org);
  const [editing, setEditing] = useState(false);

  const working = data ? new Set(data.departments.flatMap((d) => d.agents.filter((a) => a.working.length).map((a) => a.role))).size : 0;
  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Organizations'), to: paths.home() }, { label: data?.name ?? org }]}
        title={data?.name ?? org}
        description={
          data
            ? [
                t('{agents} in {departments}', { agents: tp(data.agents, '{n} agent', '{n} agents'), departments: tp(data.departments.length, '{n} department', '{n} departments') }),
                t('{n} enabled', { n: formatNumber(data.enabled_agents) }),
                t('{n} working now', { n: formatNumber(working) }),
                ...(data.git_owner ? [t('git owner {owner}', { owner: data.git_owner.owner })] : []),
              ].join(' · ')
            : t('Departments, agents, projects and budget of this organization.')
        }
        actions={
          <>
            <ButtonLink to={paths.team(org)}>{t('Team')}</ButtonLink>
            {mode === 'server' ? <ButtonLink to={paths.members(org)}>{t('Members')}</ButtonLink> : null}
            {!phone && (!data || data.can_add_project) ? (
              <ButtonLink to={paths.addProject(org)} variant="primary">
                {t('Add project')}
              </ButtonLink>
            ) : null}
          </>
        }
      />
      {error && !data ? (
        <ErrorState message={error} onRetry={reload} />
      ) : null}
      {loading && !data ? <LoadingState label={t('Loading the organization')} /> : null}
      {data ? (
        <>
          <Departments data={data} org={org} reload={reload} />
          <CardRow>
            <ProjectsCard data={data} />
            <BudgetCard data={data} onEdit={() => setEditing(true)} />
          </CardRow>
          <BudgetDialog
            open={editing}
            onClose={() => setEditing(false)}
            title={t('Budget of {name}', { name: data.name })}
            current={data.budget}
            note={t('Covers the organization as a whole. Each project keeps its own budget too, also Unlimited unless you set one.')}
            save={(p) => workApi.setOrgBudget(org, p)}
            onSaved={reload}
          />
        </>
      ) : null}
    </>
  );
}

function statusOf(a: OrgAgent): AgentStatus | null {
  return !a.enabled ? null : a.working.length ? 'working' : 'idle';
}

/** How many of the organization's projects an agent works in. */
function InProjects({ a }: { a: OrgAgent }) {
  return <span className="text-xs text-muted">{a.projects ? tp(a.projects, 'In {n} project', 'In {n} projects') : t('In no project')}</span>;
}

type Off = { agent: OrgAgent } | { department: OrgOverviewData['departments'][number]; agents: OrgAgent[] };

function Departments({ data, org, reload }: { data: OrgOverviewData; org: string; reload: () => void }) {
  const { phone } = useAuth();
  useDepartmentLink();
  const colour = useDepartmentColour();
  const [busy, setBusy] = useState(false);
  const [off, setOff] = useState<Off | null>(null);
  const canManage = data.can_manage && !phone;

  async function set(target: { role: string } | { department: string }, on: boolean, done: string) {
    setBusy(true);
    try {
      await workApi.setOrgStaff(org, target, on);
      toast({ kind: 'success', text: done });
      reload();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  const all = data.departments.flatMap((d) => d.agents);
  const lead = all.find((a) => a.role === 'chief-of-staff') ?? data.departments.find((d) => LEAD_DEPARTMENTS.includes(d.id))?.agents[0];
  const leadDep = data.departments.find((d) => lead && d.agents.includes(lead));
  const groups = data.departments
    .map((d, i) => ({ d, i, members: d.agents.filter((a) => a !== lead) }))
    .filter((g) => g.members.length || g.d.custom);
  const offName = off ? ('agent' in off ? off.agent.name : departmentName(off.department)) : '';
  return (
    <section aria-label={t('Departments')} className="flex flex-col gap-5">
      <p className="m-0 text-[13px] text-muted">{t('The agents the projects of this organization can use. Each project adds the ones it needs on its own page.')}</p>
      {data.can_manage ? <PhoneNote>{t('Add and remove agents from the computer.')}</PhoneNote> : null}
      {lead ? (
        <LeadCard a={lead} colour={colour(leadDep?.id ?? 'leadership', 0)} status={statusOf(lead)} title={t('Organization lead')}>
          <InProjects a={lead} />
        </LeadCard>
      ) : null}
      {groups.map(({ d, i, members }) => {
        const c = colour(d.id, i, d.colour);
        const on = members.filter((a) => a.enabled);
        return (
          <section key={d.id} id={departmentAnchor(d.id)} aria-label={departmentName(d)} className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <DepartmentMark id={d.id} icon={d.icon} colour={c} />
              <h2 className="m-0 font-sans text-[13px] font-semibold uppercase tracking-[0.05em] text-ink-2">{departmentName(d)}</h2>
              <span className="text-xs text-muted">
                {t('{on} of {total} on', { on: formatNumber(on.length), total: formatNumber(members.length) })}
                {members.length && members.every((a) => a.perRelease) ? ` · ${t('works per release, when you ask')}` : ''}
              </span>
              {canManage && members.length ? (
                <span className="ms-auto">
                  <Switch
                    on={on.length > 0}
                    disabled={busy}
                    label={on.length ? t('Switch {name} off', { name: departmentName(d) }) : t('Switch {name} on', { name: departmentName(d) })}
                    onChange={(v) => (v ? void set({ department: d.id }, true, t('{name} is on in the organization. Projects can add its agents now.', { name: departmentName(d) })) : setOff({ department: d, agents: on }))}
                  />
                </span>
              ) : null}
            </div>
            {members.length ? null : <NoAgents org={org} id={d.id} />}
            <AgentGrid count={members.length}>
              {[...on, ...members.filter((a) => !a.enabled)].map((a) => (
                <AgentTile
                  key={a.role}
                  a={a}
                  colour={c}
                  status={statusOf(a)}
                  action={
                    !canManage ? undefined : a.enabled ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="size-7 flex-none p-0 text-muted hover:text-ochre"
                        disabled={busy}
                        aria-label={t('Remove {name} from the organization', { name: a.name })}
                        title={t('Remove')}
                        onClick={() => setOff({ agent: a })}
                      >
                        <X size={14} aria-hidden="true" />
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 flex-none gap-1 px-2 text-xs"
                        disabled={busy}
                        aria-label={t('Add {name} to the organization', { name: a.name })}
                        onClick={() => void set({ role: a.role }, true, t('{name} is on in the organization. Projects can add it now.', { name: a.name }))}
                      >
                        <Plus size={13} aria-hidden="true" />
                        {t('Add')}
                      </Button>
                    )
                  }
                >
                  {a.enabled ? <InProjects a={a} /> : <span className="text-xs text-muted">{t('Off in the organization')}</span>}
                </AgentTile>
              ))}
            </AgentGrid>
          </section>
        );
      })}
      <ConfirmDialog
        open={off !== null}
        title={off && 'department' in off ? t('Switch {name} off?', { name: offName }) : t('Remove {name} from the organization?', { name: offName })}
        confirmLabel={off && 'department' in off ? t('Switch off') : t('Remove')}
        busy={busy}
        onClose={() => setOff(null)}
        onConfirm={() => {
          if (!off) return;
          setOff(null);
          void set('agent' in off ? { role: off.agent.role } : { department: off.department.id }, false, t('{name} is off in the organization.', { name: offName }));
        }}
      >
        {off ? (
          <p className="m-0 text-sm text-ink-2">
            {'agent' in off
              ? off.agent.projects
                ? tp(off.agent.projects, 'It leaves the {n} project it works in. Add brings it back there too.', 'It leaves the {n} projects it works in. Add brings it back there too.')
                : t('No project uses it now. Add brings it back.')
              : t('These agents leave every project of this organization: {names}. Switching it on again brings them back.', { names: off.agents.map((a) => a.name).join(t(', ')) })}
          </p>
        ) : null}
      </ConfirmDialog>
    </section>
  );
}

function stackChips(p: ProjectView): string[] {
  if (!p.stack) return [];
  return Object.values(p.stack).flatMap((ids) => ids ?? []);
}

function ProjectsCard({ data }: { data: OrgOverviewData }) {
  const { phone } = useAuth();
  return (
    <Card>
      <CardHeader
        title={t('Projects')}
        note={tp(data.projects.length, '{n} repo', '{n} repos')}
        action={
          data.can_add_project && !phone ? (
            <ButtonLink to={paths.addProject(data.id)} size="sm">
              {t('Add project')}
            </ButtonLink>
          ) : undefined
        }
      />
      {data.projects.length ? (
        <ScrollBox size="list" label={t('Projects, scrolls')} bleed>
        <ul className="m-0 list-none p-0">
          {data.projects.map((p) => {
            const chips = stackChips(p);
            return (
              <li key={p.id} className="flex flex-col gap-1.5 border-t border-line py-3.5">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <Link to={paths.project(data.id, p.id)} className="font-mono text-sm font-semibold text-ink no-underline hover:text-lapis">
                    {p.id}
                  </Link>
                  <span className="text-[13px] text-muted">
                    {!p.cloned && !p.synced?.devices
                      ? p.registry_status === 'planned'
                        ? t('Planned')
                        : t('Not cloned yet')
                      : p.features.in_flight
                        ? `${tp(p.features.in_flight, '{n} item', '{n} items')}${p.release ? ` · ${p.release}` : ''}`
                        : t('No features yet')}
                  </span>
                  {p.features.blocked ? (
                    <Badge tone="danger" dot>
                      {t('{n} blocked', { n: formatNumber(p.features.blocked) })}
                    </Badge>
                  ) : null}
                  {p.pending_approvals ? <Badge tone="waiting">{tp(p.pending_approvals, '{n} approval', '{n} approvals')}</Badge> : null}
                </div>
                {p.name !== p.id ? <span className="text-sm text-ink-2">{p.name}</span> : null}
                {p.url ? (
                  <a href={p.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 self-start font-mono text-xs no-underline">
                    {p.url.replace(/^https?:\/\//, '')}
                    <ExternalLink size={12} aria-hidden="true" className="rtl:-scale-x-100" />
                  </a>
                ) : null}
                {chips.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {chips.slice(0, 6).map((c) => (
                      <span key={c} className="rounded-md bg-band px-2 py-0.5 text-xs text-ink-2">
                        {c}
                      </span>
                    ))}
                    {chips.length > 6 ? <span className="px-1 text-xs text-muted">+{chips.length - 6}</span> : null}
                  </div>
                ) : p.status === 'new' ? (
                  <span className="text-xs text-muted">{t('Empty repo · no stack yet. The architect proposes one with the first brief.')}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
        </ScrollBox>
      ) : (
        <EmptyState
          title={t('No projects yet')}
          action={
            data.can_add_project && !phone ? (
              <ButtonLink to={paths.addProject(data.id)} variant="primary" size="sm">
                {t('Add project')}
              </ButtonLink>
            ) : undefined
          }
        >
          {t('Add a repo, existing or empty. The agents start on it once you send Horus a first brief.')}
        </EmptyState>
      )}
    </Card>
  );
}

function BudgetCard({ data, onEdit }: { data: OrgOverviewData; onEdit: () => void }) {
  const { phone } = useAuth();
  const limited = data.budget.mode === 'limited';
  const projectLimits = data.projects.filter((p) => p.budget.mode === 'limited');
  return (
    <Card>
      <CardHeader
        title={t('Organization budget')}
        note={budgetLabel(data.budget)}
        action={
          data.can_manage && !phone ? (
            <Button size="sm" onClick={onEdit}>
              {limited ? t('Edit limit') : t('Set a limit')}
            </Button>
          ) : undefined
        }
      />
      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('Today')}</span>
          <span className="font-display text-2xl">{usd(data.spent_today_usd)}</span>
          {data.daily_limit_usd !== null ? <Meter value={data.spent_today_usd} max={data.daily_limit_usd} label={t('Organization spend today')} /> : null}
          <span className="text-xs text-muted">{data.daily_limit_usd !== null ? t('of {amount} daily cap', { amount: usdShort(data.daily_limit_usd) }) : t('No daily cap')}</span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('This month')}</span>
          <span className="font-display text-2xl">{usd(data.spent_month_usd)}</span>
          {data.monthly_limit_usd !== null ? <Meter value={data.spent_month_usd} max={data.monthly_limit_usd} label={t('Organization spend this month')} /> : null}
          <span className="text-xs text-muted">{data.monthly_limit_usd !== null ? t('of {amount}', { amount: usdShort(data.monthly_limit_usd) }) : t('Unlimited')}</span>
        </div>
      </div>
      <p className="m-0 text-[13px] text-muted">
        {limited
          ? t('Agents of every {org} project pause at {amount} this month.', { org: data.name, amount: usdShort(data.monthly_limit_usd) })
          : t('No organization limit: agents keep working and Deir records the spend.')}{' '}
        {projectLimits.length
          ? [
              ...projectLimits.map((p) => t('{project} has its own limit of {budget}.', { project: p.id, budget: budgetLabel(p.budget) })),
              ...(projectLimits.length < data.projects.length ? [t('The other projects are unlimited.')] : []),
            ].join(' ')
          : data.projects.length
            ? t('Every project is unlimited too.')
            : ''}
      </p>
      <Link to={paths.budget()} className="self-start text-[13px] font-semibold no-underline">
        {t('Open budget')}
      </Link>
    </Card>
  );
}
