// On a laptop (local mode): whether this project goes up to the linked server, and whether the text of its
// features' criteria and plan goes with it (off by default: then only ids, verdicts and rounds go). The
// switches show once the laptop is linked; before that, a short note. Owners and admins of the project change them.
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
  async function change(c: { on?: boolean; share_text?: boolean }) {
    setBusy(true);
    try {
      setSync(await workApi.setProjectSync(org, project, c));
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
              onChange={(e) => void change({ on: !e.target.checked })}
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
          <label className={`flex items-start gap-3 ${allowed && !phone && sync.on ? 'cursor-pointer' : ''}`}>
            <input
              type="checkbox"
              role="switch"
              checked={sync.share_text}
              disabled={!allowed || busy || phone || !sync.on}
              onChange={(e) => void change({ share_text: e.target.checked })}
              className="mt-0.5 size-5 flex-none accent-lapis"
            />
            <span className="text-[13px]">
              <span className="font-semibold">{t('Share criteria and plan text with the server')}</span>
              <small className="block text-xs text-muted" role="status">
                {sync.share_text
                  ? t('On: the text of each feature’s acceptance criteria, brief and plan, and the reviewers’ reasons, go up to the server, so the team can read them there.')
                  : t('Off: the server gets the criteria ids, the verdicts and the rounds, never their text.')}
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
