// The project's staff: Horus on top as the project lead, then every department in its office room's colour,
// one card per agent (icon, name, role, model, and whether it works now, waits on you or is idle). Agents
// that are off sit dimmed at the end of their department, with "Add" where this project can staff them.
// A department that is off in the organization is one line with a link to the organization page.
import { Plus, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { LEAD_DEPARTMENTS } from '../../office/floor-config';
import { DepartmentMark, NoAgents } from '../agents/Department';
import { AgentGrid, AgentTile, LeadCard, useDepartmentColour, type AgentStatus } from '../agents/AgentCard';
import { errorMessage } from '../../lib/api';
import { departmentName } from '../../lib/department-name';
import { formatNumber, t } from '../../lib/i18n';
import { paths } from '../../lib/paths';
import { toast } from '../../lib/toast';
import { useAuth } from '../../auth/AuthProvider';
import { departmentAnchor, useDepartmentLink } from '../../hooks/useDepartmentLink';
import { PhoneNote } from '../PhoneNote';
import { workApi, type ProjectAgent, type ProjectOverview } from '../work/api';
import { Button, ButtonLink } from '../ui/button';
import { Card, CardHeader } from '../ui/card';
import { ConfirmDialog } from '../ui/dialog';

type Status = AgentStatus;

export function StaffingCard({ data, org, project, reload }: { data: ProjectOverview; org: string | null; project: string; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProjectAgent | null>(null);
  const colour = useDepartmentColour();
  useDepartmentLink();
  const { phone } = useAuth();
  // Staffing writes the project's files: a synced project's staff is changed on the laptop.
  const mayManage = data.can.manage && !data.project.synced;
  const canManage = mayManage && !phone;
  const agents = data.agents;
  const deps = data.departments ?? [];
  const depIndex = (id: string) => Math.max(0, deps.findIndex((d) => d.id === id));
  const depOf = (a: ProjectAgent) => a.department_id ?? deps.find((d) => d.name === a.department)?.id ?? a.department;
  const working = new Set(data.project.working.map((w) => w.role));
  const waiting = new Set(data.approvals.filter((a) => a.status === 'pending').map((a) => a.requested_by));
  const statusOf = (a: ProjectAgent): Status | null => (!a.enabled ? null : working.has(a.role) ? 'working' : waiting.has(a.role) ? 'waiting' : 'idle');

  async function run(key: string, work: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await work();
      toast({ kind: 'success', text: done });
      reload();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  if (!agents.length) {
    return (
      <Card>
        <CardHeader title={t('Staffing')} />
        <p className="m-0 text-[13px] text-muted">{t('No roster loaded: set the project up with deir init.')}</p>
      </Card>
    );
  }

  const on = agents.filter((a) => a.enabled).length;
  const lead = agents.find((a) => a.role === 'chief-of-staff') ?? agents.find((a) => LEAD_DEPARTMENTS.includes(depOf(a)));
  const leadColour = colour(lead ? depOf(lead) : 'leadership', 0);
  const groups = deps
    .filter((d) => !LEAD_DEPARTMENTS.includes(d.id))
    .map((d) => ({ d, members: agents.filter((a) => depOf(a) === d.id && a !== lead) }))
    .filter((g) => g.members.length || g.d.custom);

  return (
    <Card>
      <CardHeader title={t('Staffing')} note={t('{on} of {total} on', { on: formatNumber(on), total: formatNumber(agents.length) })} />
      {mayManage ? <PhoneNote>{t('Add and remove agents from the computer.')}</PhoneNote> : null}
      {lead ? <LeadCard a={lead} colour={leadColour} status={statusOf(lead)} title={t('Project lead')} /> : null}
      <div className="flex flex-col gap-4">
        {groups.map(({ d, members }) => {
          const c = colour(d.id, depIndex(d.id), d.colour);
          const staffed = members.filter((a) => a.enabled);
          const off = members.filter((a) => !a.enabled);
          // Every agent of it is off in the organization: nothing to add here, so say where to switch it on.
          const offAbove = members.every((a) => !a.enabled && !a.unstaffed);
          return (
            <section key={d.id} id={departmentAnchor(d.id)} aria-label={departmentName(d)} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <DepartmentMark id={d.id} icon={d.icon} colour={c} />
                <h3 className="m-0 font-sans text-[13px] font-semibold uppercase tracking-[0.05em] text-ink-2">{departmentName(d)}</h3>
                {offAbove || !members.length ? null : (
                  <span className="text-xs text-muted">
                    {t('{on} of {total} on', { on: formatNumber(staffed.length), total: formatNumber(members.length) })}
                    {d.per_release ? ` · ${t('works per release, when you ask')}` : ''}
                  </span>
                )}
              </div>
              {!members.length && org ? (
                <NoAgents org={org} id={d.id} />
              ) : offAbove ? (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-btn border border-dashed border-line bg-subtle px-3 py-2.5">
                  <span className="text-[13px] text-ink-2">
                    {org
                      ? t('Off in the organization: {names}. Switch them on there, then add them here.', { names: members.map((a) => a.name).join(t(', ')) })
                      : t('Off in the workspace: {names}. To switch them on, run {command} in the repo.', { command: `deir staff enable ${d.id}`, names: members.map((a) => a.name).join(t(', ')) })}
                  </span>
                  {org ? (
                    <ButtonLink size="sm" to={`${paths.org(org)}#${d.id}`}>
                      {t('Open the organization')}
                    </ButtonLink>
                  ) : null}
                </div>
              ) : (
                <AgentGrid count={staffed.length + off.length}>
                  {[...staffed, ...off].map((a) => {
                    const addable = !a.enabled && a.unstaffed && canManage;
                    const removable = a.enabled && canManage && a.role !== 'chief-of-staff';
                    return (
                      <AgentTile
                        key={a.role}
                        a={a}
                        colour={c}
                        status={statusOf(a)}
                        {...(!a.enabled && !a.unstaffed ? { note: data.project.org ? t('Off in the organization') : t('Off in the workspace') } : {})}
                        action={
                          addable ? (
                            <Button size="sm" variant="secondary" className="h-7 flex-none gap-1 px-2 text-xs" disabled={busy !== null} onClick={() => void run(a.role, () => workApi.setRole(org, project, a.role, true), t('{name} works here now. The agents were rendered again.', { name: a.name }))}>
                              {a.core ? <RotateCcw size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
                              {a.core ? t('Restore') : t('Add')}
                            </Button>
                          ) : removable ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="size-7 flex-none p-0 text-muted hover:text-ochre"
                              disabled={busy !== null}
                              aria-label={a.core ? t('Disable {name} in this project', { name: a.name }) : t('Remove {name} from this project', { name: a.name })}
                              title={a.core ? t('Disable') : t('Remove')}
                              onClick={() => setRemoving(a)}
                            >
                              <X size={14} aria-hidden="true" />
                            </Button>
                          ) : undefined
                        }
                      />
                    );
                  })}
                </AgentGrid>
              )}
            </section>
          );
        })}
      </div>
      <ConfirmDialog
        open={removing !== null}
        title={removing ? (removing.core ? t('Disable {name} in this project?', { name: removing.name }) : t('Remove {name} from this project?', { name: removing.name })) : ''}
        confirmLabel={removing?.core ? t('Disable') : t('Remove')}
        busy={busy !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          const a = removing;
          if (!a) return;
          setRemoving(null);
          void run(a.role, () => workApi.setRole(org, project, a.role, false), a.core ? t('{name} is disabled here. Restore brings it back.', { name: a.name }) : t('{name} no longer works here. Add brings it back.', { name: a.name }));
        }}
      >
        {removing ? (
          <p className="m-0 text-sm text-ink-2">
            {removing.core
              ? t('{name} is a core agent: it stays in the roster, takes no new work in this project, and Restore brings it back.', { name: removing.name })
              : t('{name} stays in the organization and takes no new work in this project. Add brings it back.', { name: removing.name })}
          </p>
        ) : null}
      </ConfirmDialog>
    </Card>
  );
}
