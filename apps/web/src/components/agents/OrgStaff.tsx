// Switching an organization's departments and agents on and off, for the organization page and the Team page.
// Switching off asks first, because the agents leave the organization's projects.
import { Power } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { departmentName } from '../../lib/department-name';
import { t, tp } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/dialog';
import { Switch } from '../ui/switch';
import { workApi, type OrgAgent, type OrgOverviewData } from '../work/api';

type Department = OrgOverviewData['departments'][number];
type Off = { agent: OrgAgent } | { department: Department; agents: OrgAgent[] };

export function useOrgStaff(org: string, reload: () => void) {
  const [busy, setBusy] = useState(false);
  const [off, setOff] = useState<Off | null>(null);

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

  const offName = off ? ('agent' in off ? off.agent.name : departmentName(off.department)) : '';
  return {
    busy,
    addAgent: (a: OrgAgent) => void set({ role: a.role }, true, t('{name} is on in the organization. Projects can add it now.', { name: a.name })),
    askAgentOff: (a: OrgAgent) => setOff({ agent: a }),
    switchOn: (d: Department) => void set({ department: d.id }, true, t('{name} is on in the organization. Projects can add its agents now.', { name: departmentName(d) })),
    askOff: (d: Department, agents: OrgAgent[]) => setOff({ department: d, agents }),
    dialog: (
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
    ),
  };
}

/** A department's own control: a plain "Switch on" button while all of it is off, a labelled switch once any of it is on. */
export function DepartmentSwitch({ d, members, staff }: { d: Department; members: OrgAgent[]; staff: ReturnType<typeof useOrgStaff> }) {
  const on = members.filter((a) => a.enabled);
  const name = departmentName(d);
  if (!members.length) return null;
  if (!on.length)
    return (
      <Button size="sm" variant="primary" className="h-7 gap-1.5 px-2.5 text-xs" disabled={staff.busy} aria-label={t('Switch {name} on', { name })} onClick={() => staff.switchOn(d)}>
        <Power size={13} aria-hidden="true" />
        {t('Switch on')}
      </Button>
    );
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden="true" className="text-xs text-muted">
        {t('Switched on')}
      </span>
      <Switch on disabled={staff.busy} label={t('Switch {name} off', { name })} onChange={() => staff.askOff(d, on)} />
    </span>
  );
}
