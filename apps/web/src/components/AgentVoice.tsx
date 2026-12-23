// How the agents talk to the human on this machine: the language of Horus's briefs, questions and reports,
// and the light persona (Horus introduces himself once; relayed messages carry "Ptah · Backend builder:").
import { useEffect, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { t, type Locale } from '../lib/i18n';
import { toast } from '../lib/toast';
import { useAuth } from '../auth/AuthProvider';
import { Segmented } from './ui/segmented';

interface Prefs {
  language: Locale;
  persona: boolean;
}

/** A paired phone may switch the language only; the persona stays on the computer. */
export function AgentVoice({ canEdit }: { canEdit: boolean }) {
  const { phone } = useAuth();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Prefs>('/api/preferences').then(setPrefs, (e: unknown) => setError(errorMessage(e)));
  }, []);
  async function save(patch: Partial<Prefs>) {
    try {
      if (patch.language && Object.keys(patch).length === 1) {
        const saved = await api<{ language: Locale }>('/api/preferences/language', { method: 'POST', body: { language: patch.language } });
        setPrefs((p) => (p ? { ...p, language: saved.language } : p));
      } else {
        setPrefs(await api<Prefs>('/api/preferences', { method: 'POST', body: patch }));
      }
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    }
  }
  if (!prefs) return error ? <p className="m-0 text-[13px] text-ochre">{error}</p> : null;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex min-w-[220px] flex-1 flex-col">
          <span className="font-semibold">{t('Language of the agents')}</span>
          <span className="text-[13px] text-muted">{t("Horus's briefs, questions and reports. Specs, plans and code stay in English. New sessions follow it.")}</span>
        </div>
        <Segmented<Locale>
          label={t('Language of the agents')}
          value={prefs.language}
          disabled={!canEdit}
          onChange={(language) => void save({ language })}
          options={[
            { value: 'en', label: 'English' },
            { value: 'ar', label: 'العربية' },
          ]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex min-w-[220px] flex-1 flex-col">
          <span className="font-semibold">{t('Names and signatures')}</span>
          <span className="text-[13px] text-muted">{t('Horus introduces himself once per session, and what other agents say is signed, for example "Ptah · Backend builder:". No role-play beyond the names.')}</span>
        </div>
        <Segmented<'on' | 'off'>
          label={t('Names and signatures')}
          value={prefs.persona ? 'on' : 'off'}
          disabled={!canEdit || phone}
          onChange={(v) => void save({ persona: v === 'on' })}
          options={[
            { value: 'on', label: t('On') },
            { value: 'off', label: t('Off') },
          ]}
        />
      </div>
      {!canEdit ? <p className="m-0 text-[13px] text-muted">{t('Only the workspace owner changes these.')}</p> : null}
    </div>
  );
}
