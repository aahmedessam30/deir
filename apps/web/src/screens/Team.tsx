// The team of one organization: every department, the built-in ones and its own, with their agents. Owners and
// admins add a department (names, colour, icon), add custom agents to any department and edit any agent (the AI
// tool and model it runs on; the whole file of a custom one) here. They
// switch a department on and off for the organization here too; one agent, on the organization page. /team?org=<id> opens one organization.
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { AgentGrid, AgentTile, useDepartmentColour } from '../components/agents/AgentCard';
import { AddAgentDialog, type AgentStart } from '../components/agents/AddAgent';
import { EditAgentDialog } from '../components/agents/EditAgent';
import { CustomAgentsCard } from '../components/agents/CustomAgents';
import { agentsApi, type DepartmentInfo, type ExistingAgent } from '../components/agents/custom-agents-api';
import { DepartmentSwitch, useOrgStaff } from '../components/agents/OrgStaff';
import { DepartmentDialog, DepartmentMark } from '../components/agents/Department';
import { OrgSwitcher } from '../components/OrgPicker';
import { PageHeader } from '../components/PageHeader';
import { PhoneNote } from '../components/PhoneNote';
import { Button, ButtonLink } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { ConfirmDialog } from '../components/ui/dialog';
import { workApi, type OrgOverviewData } from '../components/work/api';
import { ErrorState, LoadingState } from '../components/work/ui';
import { useApi } from '../hooks/useApi';
import { departmentAnchor, useDepartmentLink } from '../hooks/useDepartmentLink';
import { errorMessage, org as orgApi } from '../lib/api';
import { departmentName } from '../lib/department-name';
import { t, tp } from '../lib/i18n';
import { recentFirst, recentOrgs } from '../lib/org-list';
import { paths } from '../lib/paths';
import { toast } from '../lib/toast';

export default function Team() {
  const [params, setParams] = useSearchParams();
  const companies = useApi(() => orgApi.list(), []);
  const list = companies.data ?? [];
  const selected = params.get('org') ?? (recentFirst(list, recentOrgs()).recent[0] ?? list[0])?.id ?? '';
  const company = list.find((c) => c.id === selected);
  const { data, error, reload } = useApi(selected ? () => workApi.orgOverview(selected) : null, [selected]);

  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Organizations'), to: paths.home() }, ...(company ? [{ label: company.name || company.id, to: paths.org(company.id) }] : []), { label: t('Team') }]}
        title={t('Team')}
        description={t('The departments of an organization and the agents in them. Add your own, and switch a department on or off for every project.')}
        picker={<OrgSwitcher list={list} value={selected} onChange={(id) => setParams({ org: id }, { replace: true })} />}
      />
      {companies.data && !list.length ? (
        <Card>
          <CardHeader title={t('No organization yet')} note={t('A team belongs to an organization. Add one first.')} />
          <div>
            <ButtonLink to={paths.addOrganization()} variant="primary">
              {t('Add organization')}
            </ButtonLink>
          </div>
        </Card>
      ) : null}
      {companies.error || error ? <ErrorState message={companies.error ?? error ?? ''} onRetry={companies.error ? companies.reload : reload} /> : null}
      {selected && !data && !error ? <LoadingState label={t('Loading the team')} /> : null}
      {data ? <Departments key={data.id} org={data.id} data={data} reload={reload} /> : null}
    </>
  );
}

type Department = OrgOverviewData['departments'][number];

function Departments({ org, data, reload }: { org: string; data: OrgOverviewData; reload: () => void }) {
  const { phone } = useAuth();
  // Paired phones see the team only: the custom agents' files, and changing anything, stay on the computer.
  const agents = useApi(phone ? null : () => agentsApi.list(org), [org, phone]);
  const manage = agents.data?.can_manage ? agents.data : null;
  const colour = useDepartmentColour();
  const staff = useOrgStaff(org, reload);
  useDepartmentLink();
  const [editing, setEditing] = useState<{ start?: DepartmentInfo } | null>(null);
  const [adding, setAdding] = useState<AgentStart | null>(null);
  const [choosing, setChoosing] = useState<{ agent: ExistingAgent; colour: string } | null>(null);
  const [removing, setRemoving] = useState<Department | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = () => {
    agents.reload();
    reload();
  };

  /** A custom agent opens with its whole file, a built-in one with its AI tool and model. */
  const edit = (role: string, colour: string) => {
    const custom = manage?.agents.find((a) => a.role === role);
    if (custom) return setAdding({ text: custom.text, replace: true });
    const agent = manage?.existing.find((a) => a.role === role);
    if (agent) setChoosing({ agent, colour });
  };

  return (
    <>
      <section aria-label={t('Departments')} className="flex flex-col gap-5">
        <PhoneNote>{t('Add departments and agents from the computer.')}</PhoneNote>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-muted">
            {t('{agents} in {departments}', { agents: tp(data.agents, '{n} agent', '{n} agents'), departments: tp(data.departments.length, '{n} department', '{n} departments') })}
          </span>
          <span className="ms-auto flex flex-wrap gap-2">
            <ButtonLink size="sm" to={paths.org(org)}>
              {t('Open the organization')}
            </ButtonLink>
            {manage ? (
              <Button size="sm" variant="primary" onClick={() => setEditing({})}>
                {t('New department')}
              </Button>
            ) : null}
          </span>
        </div>
        {data.departments.map((d, i) => {
          const c = colour(d.id, i, d.colour);
          const name = departmentName(d);
          const own = manage?.departments.find((x) => x.id === d.id && x.custom);
          return (
            <section key={d.id} id={departmentAnchor(d.id)} aria-label={name} className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <DepartmentMark id={d.id} icon={d.icon} colour={c} />
                <h2 className="m-0 font-sans text-[13px] font-semibold uppercase tracking-[0.05em] text-ink-2">{name}</h2>
                <span className="text-xs text-muted">{tp(d.agents.length, '{n} agent', '{n} agents')}</span>
                {manage && d.id !== 'leadership' && d.id !== 'custom' ? (
                  <span className="ms-auto flex items-center gap-1">
                    {own ? (
                      <Button size="sm" variant="ghost" className="size-7 p-0" aria-label={t('Edit {name}', { name })} title={t('Edit')} onClick={() => setEditing({ start: own })}>
                        <Pencil size={14} aria-hidden="true" />
                      </Button>
                    ) : null}
                    {own && !d.agents.length ? (
                      <Button size="sm" variant="ghost" className="size-7 p-0 hover:text-ochre" aria-label={t('Remove {name}', { name })} title={t('Remove')} onClick={() => setRemoving(d)}>
                        <Trash2 size={14} aria-hidden="true" />
                      </Button>
                    ) : null}
                    <span className="me-1.5">
                      <DepartmentSwitch d={d} members={d.agents} staff={staff} />
                    </span>
                    <Button size="sm" className="h-7 gap-1 px-2 text-xs" aria-label={t('Add an agent to {name}', { name })} onClick={() => setAdding({ text: '', replace: false, department: d.id })}>
                      <Plus size={13} aria-hidden="true" />
                      {t('Add an agent')}
                    </Button>
                  </span>
                ) : null}
              </div>
              {d.id === 'custom' ? <p className="m-0 text-[13px] text-muted">{t('These agents were added before departments were asked for. Edit each one below and choose its department.')}</p> : null}
              {d.agents.length ? (
                <AgentGrid count={d.agents.length}>
                  {d.agents.map((a) => (
                    <AgentTile
                      key={a.role}
                      a={a}
                      colour={c}
                      status={null}
                      ai
                      action={
                        manage ? (
                          <Button size="sm" variant="ghost" className="size-8 flex-none self-start p-0" aria-label={t('Edit {name}', { name: a.name })} title={t('Edit')} onClick={() => edit(a.role, c)}>
                            <Pencil size={14} aria-hidden="true" />
                          </Button>
                        ) : null
                      }
                    >
                      {a.enabled ? null : <span className="text-xs text-muted">{t('Off in the organization')}</span>}
                    </AgentTile>
                  ))}
                </AgentGrid>
              ) : (
                <p className="m-0 rounded-btn border border-dashed border-line bg-subtle px-3 py-2.5 text-[13px] text-ink-2">{t('No agents in this department yet.')}</p>
              )}
            </section>
          );
        })}
      </section>
      {phone ? null : <CustomAgentsCard list={agents} onAdd={setAdding} onChanged={changed} org={org} />}
      {editing && manage ? (
        <DepartmentDialog
          org={org}
          colours={manage.colours}
          icons={manage.icons}
          start={editing.start}
          onCancel={() => setEditing(null)}
          onSaved={(d) => {
            toast({ kind: 'success', text: editing.start ? t('{name} is saved.', { name: departmentName(d) }) : t('{name} is ready. Add its first agent.', { name: departmentName(d) }) });
            setEditing(null);
            changed();
          }}
        />
      ) : null}
      {adding && manage ? <AddAgentDialog org={org} orgName={data.name || org} data={manage} start={adding} onDepartment={changed} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); changed(); }} /> : null}
      {choosing && manage ? <EditAgentDialog org={org} agent={choosing.agent} colour={choosing.colour} data={manage} onClose={() => setChoosing(null)} onSaved={() => { setChoosing(null); changed(); }} /> : null}
      {staff.dialog}
      <ConfirmDialog
        open={removing !== null}
        title={t('Remove {name}?', { name: removing ? departmentName(removing) : '' })}
        confirmLabel={t('Remove')}
        busy={busy}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          if (!removing) return;
          setBusy(true);
          try {
            await agentsApi.removeDepartment(org, removing.id);
            toast({ kind: 'success', text: t('{name} was removed.', { name: departmentName(removing) }) });
            changed();
          } catch (e) {
            toast({ kind: 'error', text: errorMessage(e) });
          } finally {
            setBusy(false);
            setRemoving(null);
          }
        }}
      >
        {t('The department and its room in the office go away. No agent is in it.')}
      </ConfirmDialog>
    </>
  );
}
