// What one work item cost so far, in all, by agent and by day, and the most it may cost: Unlimited, or an
// amount for the whole item that whoever sets the project's budget chooses.
import { useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { errorMessage } from '../../lib/api';
import { formatNumber, intlLocale, t } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import { PhoneNote } from '../PhoneNote';
import { Button } from '../ui/button';
import { Card, CardHeader } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, FormMessage, Input } from '../ui/input';
import { ScrollBox } from '../ui/scroll';
import { Segmented } from '../ui/segmented';
import type { FeatureCost as Cost } from './api';
import { ColLabel, Meter, usd, usdShort } from './ui';

export function FeatureCost({ cost, save, onSaved }: { cost: Cost; save: (maxUsd: number | null) => Promise<unknown>; onSaved: () => void }) {
  const { phone } = useAuth();
  const [editing, setEditing] = useState(false);
  const limited = cost.limit_usd !== null;
  const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(intlLocale(), { month: 'short', day: 'numeric' });
  return (
    <Card>
      <CardHeader
        title={t('Cost')}
        note={t('Everything the agents spent on this item, estimated from the tokens they used.')}
        action={
          cost.can_manage_budget && !phone ? (
            <Button size="sm" onClick={() => setEditing(true)}>
              {limited ? t('Edit limit') : t('Set a limit')}
            </Button>
          ) : undefined
        }
      />
      {cost.can_manage_budget ? <PhoneNote>{t('Change budgets from the computer.')}</PhoneNote> : null}
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px]">
          <b className="font-display text-[28px] font-normal leading-9">{usd(cost.spent_usd)}</b>{' '}
          <span className="text-muted">{cost.limit_usd !== null ? t('of {limit}', { limit: usdShort(cost.limit_usd) }) : cost.synced ? null : t('Unlimited')}</span>
        </span>
        {cost.limit_usd !== null ? <Meter value={cost.spent_usd} max={cost.limit_usd} label={t('Cost of this item')} /> : null}
        {cost.limit_usd !== null && cost.max_usd !== null && cost.limit_usd > cost.max_usd ? (
          <span className="text-xs text-muted">{t('{limit} was set, and raises you approved added {extra}.', { limit: usdShort(cost.max_usd), extra: usdShort(cost.limit_usd - cost.max_usd) })}</span>
        ) : null}
      </div>
      {cost.agents.length ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-x-8 gap-y-4">
          <Shares title={t('By agent')} total={cost.spent_usd} rows={cost.agents.map((a) => ({ key: a.role, label: a.name, usd: a.usd }))} />
          <Shares title={t('By day')} total={cost.spent_usd} rows={[...cost.days].reverse().map((d) => ({ key: d.day, label: day(d.day), usd: d.usd }))} />
        </div>
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('No spend is linked to this item yet. Spend from before Deir linked it to items stays on the project only.')}</p>
      )}
      <LimitDialog open={editing} onClose={() => setEditing(false)} current={cost.max_usd} save={save} onSaved={onSaved} />
    </Card>
  );
}

function Shares({ title, total, rows }: { title: string; total: number; rows: { key: string; label: ReactNode; usd: number }[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={title}>
      <ColLabel>{title}</ColLabel>
      <ScrollBox size="list" label={title}>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((r) => {
            const share = total > 0 ? Math.min(1, r.usd / total) : 0;
            return (
              <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_minmax(60px,1fr)_auto_36px] items-center gap-2.5 text-[13px]">
                <span className="truncate">{r.label}</span>
                <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-band">
                  <span className="block h-full rounded-full bg-muted" style={{ width: `${share * 100}%` }} />
                </span>
                <b className="text-end font-semibold tabular-nums">{usd(r.usd)}</b>
                <span className="text-end text-xs tabular-nums text-muted">{formatNumber(share, { style: 'percent' })}</span>
              </li>
            );
          })}
        </ul>
      </ScrollBox>
    </section>
  );
}

function LimitDialog({ open, onClose, current, save, onSaved }: { open: boolean; onClose: () => void; current: number | null; save: (maxUsd: number | null) => Promise<unknown>; onSaved: () => void }) {
  const [mode, setMode] = useState<'unlimited' | 'limited'>('unlimited');
  const [max, setMax] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fill the form when the dialog opens, not on a live reload while the person types.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setMode(current === null ? 'unlimited' : 'limited');
      setMax(current === null ? '' : String(current));
      setError(null);
    }
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const amount = Number(max);
    if (mode === 'limited' && !(max.trim() && Number.isFinite(amount) && amount > 0)) {
      setError(t('Enter a limit above 0.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await save(mode === 'limited' ? amount : null);
      toast({ kind: 'success', text: t('The budget is saved.') });
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('Limit of this item')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" onClick={() => submit()} disabled={busy}>
            {busy ? t('Saving…') : t('Save budget')}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Segmented
          label={t('Budget')}
          value={mode}
          disabled={busy}
          onChange={setMode}
          options={[
            { value: 'unlimited', label: t('Unlimited') },
            { value: 'limited', label: t('Set a limit') },
          ]}
        />
        {mode === 'unlimited' ? (
          <p className="m-0 text-[13px] text-muted">{t('No limit: agents keep working and Deir only records the spend. Switch to Set a limit any time.')}</p>
        ) : (
          <Field label={t('Most this item may cost (USD)')} hint={t('A hard stop: agents pause and Horus asks you to raise it or wait.')}>
            {({ id, describedBy }) => <Input id={id} aria-describedby={describedBy} inputMode="decimal" type="number" min="0.01" step="0.01" required value={max} disabled={busy} onChange={(e) => setMax(e.target.value)} />}
          </Field>
        )}
        <p className="m-0 text-xs text-muted">{t('For the whole item, whatever the day or month. The project and organization budgets still apply.')}</p>
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
