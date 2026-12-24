// "Change" beside an item's kind: choose another kind, then confirm that the item starts again from the first
// step of that kind's lane. Shown only while the build has not started, to the people who approve the item's
// criteria and plan, in the office of the laptop that runs it (not on a server or a paired phone).
import { useState } from 'react';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { FormMessage } from '../ui/input';
import { approvalKindLabel } from '../work/ui';
import { errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import { featuresApi, type FeatureDetail } from './api';
import { asKind, isKind, kindIcon, kindLabel, laneLine } from './kinds';

export function ChangeKind({ f, onDone }: { f: FeatureDetail; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = asKind(f.kind);
  const choice = f.kind_change.choices.find((c) => c.kind === chosen) ?? null;
  const pending = f.approvals.filter((a) => a.status === 'pending' && ['G1', 'G2', 'GD'].includes(a.kind));
  const close = () => {
    if (busy) return;
    setOpen(false);
    setConfirming(false);
    setChosen(null);
    setError(null);
  };
  async function change() {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      await featuresApi.changeKind(f.org, f.project, f.slug, choice.kind);
      toast({ kind: 'success', text: t('Kind changed to {kind}. {title} starts again.', { title: f.title, kind: kindLabel(asKind(choice.kind)) }) });
      setBusy(false);
      close();
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  const newKind = choice ? kindLabel(asKind(choice.kind)) : '';
  return (
    <>
      <Button variant="link" className="text-[13px]" onClick={() => setOpen(true)} aria-label={t('Change the kind')}>
        {t('Change')}
      </Button>
      <Dialog
        open={open}
        onClose={close}
        title={confirming && choice ? t('Change to {kind} and start again?', { kind: newKind }) : t('Change the kind')}
        footer={
          confirming ? (
            <>
              <Button onClick={() => setConfirming(false)} disabled={busy}>
                {t('Back')}
              </Button>
              <Button variant="danger" onClick={change} disabled={busy}>
                {busy ? t('Starting again…') : t('Change and start again')}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={close}>{t('Cancel')}</Button>
              <Button variant="primary" disabled={!choice || choice.kind === current} onClick={() => setConfirming(true)}>
                {t('Continue')}
              </Button>
            </>
          )
        }
      >
        {confirming && choice ? (
          <div className="flex flex-col gap-3">
            <p className="m-0">{t('{title} starts again from its first step and goes through the steps of {kind}, as a new item would. Horus picks it up from there.', { title: f.title, kind: newKind })}</p>
            <div className="flex flex-col gap-1.5">
              <b className="font-semibold text-ink">{t('Set aside')}</b>
              <ul className="m-0 flex list-disc flex-col gap-1 ps-5">
                {pending.length ? <li>{t('The approvals that wait for you are withdrawn: {list}.', { list: pending.map((a) => approvalKindLabel(a)).join(t(', ')) })}</li> : null}
                <li>{t('The criteria, the plan and the other documents written so far. They stay in the item’s folder, under previous/, and no longer count.')}</li>
                <li>{t('Approvals given before the change no longer count.')}</li>
              </ul>
            </div>
            <div className="flex flex-col gap-1.5">
              <b className="font-semibold text-ink">{t('Kept')}</b>
              <p className="m-0">{t('Your request as you wrote it, the item’s name and address, its cost so far and what happened to it.')}</p>
            </div>
            {error ? <FormMessage kind="error">{error}</FormMessage> : null}
          </div>
        ) : (
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-2 p-0 text-muted">{t('Each kind runs its own steps. You can change it until the build starts.')}</legend>
            {f.kind_change.choices.map((c) => {
              const k = isKind(c.kind) ? c.kind : null;
              if (!k) return null;
              const Icon = kindIcon(k);
              const isCurrent = k === current;
              const disabled = isCurrent || !c.allowed;
              const id = `kind-${k}`;
              return (
                <label
                  key={k}
                  htmlFor={id}
                  className={cn(
                    'flex items-start gap-3 rounded-btn border px-3 py-2.5',
                    disabled ? 'cursor-not-allowed border-line opacity-70' : 'cursor-pointer border-line-strong hover:bg-band',
                    chosen === k && 'border-lapis bg-lapis-bg',
                  )}
                >
                  <input id={id} type="radio" name="kind" value={k} checked={chosen === k} disabled={disabled} onChange={() => setChosen(k)} className="mt-1 size-4 flex-none accent-lapis" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                      <Icon size={14} aria-hidden="true" className="text-muted" />
                      {kindLabel(k)}
                      {isCurrent ? <span className="text-[12.5px] font-normal text-muted">{t('(now)')}</span> : null}
                    </span>
                    <span className="text-[13px] text-muted">{c.allowed ? laneLine(c.lane) : t('This project does not allow the {lane} lane.', { lane: c.lane })}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}
      </Dialog>
    </>
  );
}
