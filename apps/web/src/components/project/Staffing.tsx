// The project's staff: Horus on top as the project lead, then every department in its office room's colour,
// one card per agent (icon, name, role, model, and whether it works now, waits on you or is idle). Agents
// that are off sit dimmed at the end of their department, with "Add" where this project can staff them.
// A department that works per release (marketing) stays folded, with its on/off switch.
import { ChevronDown, Plus, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { LEAD_DEPARTMENTS } from '../../office/floor-config';
import { AgentGrid, AgentTile, LeadCard, useDepartmentColour, type AgentStatus } from '../agents/AgentCard';
import { errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatNumber, t } from '../../lib/i18n';
import { workApi, type ProjectAgent, type ProjectOverview } from '../work/api';
import { Button } from '../ui/button';
import { Card, CardHeader } from '../ui/card';
import { ConfirmDialog } from '../ui/dialog';
import { FormMessage } from '../ui/input';

type Msg = { kind: 'error' | 'success'; text: string } | null;
type Status = AgentStatus;

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn('relative h-[22px] w-[38px] flex-none rounded-full border border-transparent transition-colors disabled:opacity-50', on ? 'bg-lapis' : 'bg-line-strong')}
    >
      <span aria-hidden="true" className={cn('absolute top-[2px] size-4 rounded-full bg-surface shadow-card transition-[inset-inline-start]', on ? 'start-[18px]' : 'start-[2px]')} />
    </button>
  );
}

export function StaffingCard({ data, org, project, reload }: { data: ProjectOverview; org: string | null; project: string; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProjectAgent | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const colour = useDepartmentColour();
  const canManage = data.can.manage_budget;
  const agents = data.agents;
  const deps = data.departments ?? [];
  const depIndex = (id: string) => Math.max(0, deps.findIndex((d) => d.id === id));
  const depOf = (a: ProjectAgent) => a.department_id ?? deps.find((d) => d.name === a.department)?.id ?? a.department;
  const working = new Set(data.project.working.map((w) => w.role));
  const waiting = new Set(data.approvals.filter((a) => a.status === 'pending').map((a) => a.requested_by));
  const statusOf = (a: ProjectAgent): Status | null => (!a.enabled ? null : working.has(a.role) ? 'working' : waiting.has(a.role) ? 'waiting' : 'idle');

  async function run(key: string, work: () => Promise<unknown>, done: string) {
    setBusy(key);
    setMsg(null);
    try {
      await work();
      setMsg({ kind: 'success', text: done });
      reload();
    } catch (e) {
      setMsg({ kind: 'error', text: errorMessage(e) });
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
    .filter((g) => g.members.length);

  return (
    <Card>
      <CardHeader title={t('Staffing')} note={t('{on} of {total} on', { on: formatNumber(on), total: formatNumber(agents.length) })} />
      {lead ? <LeadCard a={lead} colour={leadColour} status={statusOf(lead)} title={t('Project lead')} /> : null}
      <div className="flex flex-col gap-4">
        {groups.map(({ d, members }) => {
          const c = colour(d.id, depIndex(d.id));
          const staffed = members.filter((a) => a.enabled);
          const off = members.filter((a) => !a.enabled);
          const folded = d.per_release;
          const expanded = !folded || open[d.id] === true;
          return (
            <section key={d.id} aria-label={t(d.name)} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <span aria-hidden="true" className="h-4 w-1 rounded-full" style={{ background: c }} />
                {folded ? (
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [d.id]: !expanded }))} className="flex items-center gap-1.5 border-0 bg-transparent p-0 text-start font-sans text-[13px] font-semibold uppercase tracking-[0.05em] text-ink-2">
                    {t(d.name)}
                    <ChevronDown size={14} aria-hidden="true" className={cn('transition-transform', expanded && 'rotate-180')} />
                  </button>
                ) : (
                  <h3 className="m-0 font-sans text-[13px] font-semibold uppercase tracking-[0.05em] text-ink-2">{t(d.name)}</h3>
                )}
                <span className="text-xs text-muted">
                  {t('{on} of {total} on', { on: formatNumber(staffed.length), total: formatNumber(members.length) })}
                  {folded ? ` · ${t('works per release, when you ask')}` : ''}
                </span>
                {folded && canManage ? (
                  <span className="ms-auto flex items-center gap-2 text-xs text-muted">
                    {d.on ? t('on here') : t('off here')}
                    <Switch
                      on={d.on}
                      disabled={busy !== null}
                      label={d.on ? t('Switch {name} off', { name: t(d.name) }) : t('Switch {name} on', { name: t(d.name) })}
                      onChange={(v) => void run(d.id, () => workApi.setDepartment(org, project, d.id, v), v ? t('{name} is on for this project. The agents were rendered again.', { name: t(d.name) }) : t('{name} is off for this project. The agents were rendered again.', { name: t(d.name) }))}
                    />
                  </span>
                ) : folded ? (
                  <span className="ms-auto text-xs text-muted">{d.on ? t('on here') : t('off here')}</span>
                ) : null}
              </div>
              {expanded ? (
                <AgentGrid count={staffed.length + off.length}>
                  {[...staffed, ...off].map((a) => {
                    const addable = !a.enabled && a.unstaffed && !a.perRelease && canManage;
                    const removable = a.enabled && !a.perRelease && canManage && a.role !== 'chief-of-staff';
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
              ) : null}
            </section>
          );
        })}
      </div>
      {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}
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
