// The local owner's name, asked once on the first visit to the office (if "deir office" or "deir service
// install" did not ask it in the terminal), prefilled from git's user.name or the OS account's name. Left
// empty, those are used, and only then "Boss". Editable in Profile. Server mode has accounts with names.
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Dialog } from './ui/dialog';

interface NameState {
  name: string;
  asked: boolean;
  suggestion: string;
}

async function saveName(name: string): Promise<void> {
  await api('/api/profile/name', { method: 'POST', body: { name } });
}

/** The name field with Save: used by the first-run question and by Profile. */
function NameForm({ initial, onSaved, submitLabel, extra }: { initial: string; onSaved: () => void; submitLabel?: string; extra?: React.ReactNode }) {
  const id = useId();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setName(initial), [initial]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saveName(name);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[13px] font-semibold">{t('Your name')}</label>
      <Input
        id={id}
        value={name}
        maxLength={60}
        autoComplete="name"
        onChange={(e) => setName(e.target.value)}
              />
      <p className="m-0 text-xs text-muted">{t('Left empty, the office uses your git name, else your computer account\'s name, else "Boss".')}</p>
      {error ? <p role="alert" className="m-0 text-[13px] text-ochre">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {extra}
        <Button type="submit" variant="primary" disabled={busy}>{submitLabel ?? t('Save')}</Button>
      </div>
    </form>
  );
}

/** Asks the name once, the first time the office opens (local mode). */
export function NameQuestion() {
  const { mode, phone, refresh } = useAuth();
  const [state, setState] = useState<NameState | null>(null);
  useEffect(() => {
    if (mode !== 'local' || phone) return;
    let live = true;
    api<NameState>('/api/profile/name')
      .then((s) => live && setState(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [mode, phone]);
  if (mode !== 'local' || phone || !state || state.asked) return null;
  const done = () => {
    setState({ ...state, asked: true });
    void refresh();
  };
  return (
    <Dialog open onClose={() => void saveName('').then(done, done)} title={t('Welcome to the office. What should we call you?')} footer={<></>}>
      <p className="m-0 mb-3">{t('The office and Horus greet you by this name. You can change it later in Profile.')}</p>
      <NameForm
        initial={state.suggestion}
        onSaved={done}
        submitLabel={t('Continue')}
        extra={<Button type="button" onClick={() => void saveName('').then(done, done)}>{t('Skip')}</Button>}
      />
    </Dialog>
  );
}
