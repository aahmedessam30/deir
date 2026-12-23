// On a laptop (local mode): whether this project goes up to the linked server. The switch shows once the
// laptop is linked; before that, a short note. Owners and admins of the project change it.
import { useState } from 'react';
import { workApi, type ProjectOverview, type ProjectSync } from '../work/api';
import { Card, CardHeader } from '../ui/card';
import { toast } from '../../lib/toast';
import { useAuth } from '../../auth/AuthProvider';
import { PhoneNote } from '../PhoneNote';
import { errorMessage } from '../../lib/api';
import { t } from '../../lib/i18n';

export function SyncCard({ data, org, project }: { data: ProjectOverview; org: string | null; project: string }) {
  const [sync, setSync] = useState<ProjectSync | null | undefined>(data.sync);
  const [busy, setBusy] = useState(false);
  const { phone } = useAuth();
  if (!sync) return null;
  const allowed = data.can.sync === true;
  async function change(on: boolean) {
    setBusy(true);
    try {
      setSync(await workApi.setProjectSync(org, project, on));
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader title={t('Sync with the server')} />
      {sync.linked ? (
        <>
          <label className={`flex items-start gap-3 ${allowed && !phone ? 'cursor-pointer' : ''}`}>
            <input
              type="checkbox"
              role="switch"
              checked={!sync.on}
              disabled={!allowed || busy || phone}
              onChange={(e) => void change(!e.target.checked)}
              className="mt-0.5 size-5 flex-none accent-lapis"
            />
            <span className="text-[13px]">
              <span className="font-semibold">{t("Don't sync this project")}</span>
              <small className="block text-xs text-muted" role="status">
                {sync.on
                  ? t('Sync is on: changes in this project go up to the linked server.')
                  : t('Sync is off: changes stay on this laptop and go up, once each, when you turn it back on.')}
              </small>
            </span>
          </label>
          {!allowed ? <p className="m-0 text-xs text-muted">{t("Only the project's owners and admins change this.")}</p> : <PhoneNote>{t('Change this from the computer.')}</PhoneNote>}
        </>
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('This laptop is not linked to a server yet. Once it is, you can keep this project off the server here.')}</p>
      )}
    </Card>
  );
}
