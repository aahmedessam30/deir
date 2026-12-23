// Set or clear a budget, for an organization or a project. Budgets are optional: "Unlimited" is the
// default and never blocks (spend is still recorded); "Set a limit" takes a monthly amount and an
// optional daily cap. Only owners of the organization (or of the project) can change it; the office
// checks again (manage_org).
import { useState, type FormEvent } from 'react';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, FormMessage, Input } from '../ui/input';
import { errorMessage } from '../../lib/api';
import { t } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import type { BudgetPolicy } from './api';
import { budgetLabel } from './ui';
import { Segmented } from '../ui/segmented';

/** The form's state for a budget (strings, so the fields can be empty). */
export interface BudgetDraft {
  mode: 'unlimited' | 'limited';
  monthly: string;
  daily: string;
}

export function draftOf(p: BudgetPolicy | null | undefined): BudgetDraft {
  return p && p.mode === 'limited'
    ? { mode: 'limited', monthly: p.monthly_usd !== undefined ? String(p.monthly_usd) : '', daily: p.daily_usd !== undefined ? String(p.daily_usd) : '' }
    : { mode: 'unlimited', monthly: '', daily: '' };
}

/** A policy from the form, or the problem with it. Per-agent caps already set are kept. */
export function policyOf(d: BudgetDraft, keep?: BudgetPolicy | null): { policy?: BudgetPolicy; error?: string } {
  const perAgent = keep?.per_agent ? { per_agent: keep.per_agent } : {};
  if (d.mode === 'unlimited') return { policy: { mode: 'unlimited', ...perAgent } };
  const monthly = Number(d.monthly);
  if (!d.monthly.trim() || !Number.isFinite(monthly) || monthly <= 0) return { error: t('Enter a monthly limit above 0.') };
  if (d.daily.trim()) {
    const daily = Number(d.daily);
    if (!Number.isFinite(daily) || daily <= 0) return { error: t('The daily cap must be a number above 0, or empty.') };
    if (daily > monthly) return { error: t('The daily cap cannot be more than the monthly limit.') };
    return { policy: { mode: 'limited', monthly_usd: monthly, daily_usd: daily, ...perAgent } };
  }
  return { policy: { mode: 'limited', monthly_usd: monthly, ...perAgent } };
}

/** The Unlimited / Set a limit fields, used inline (Add organization) and in the dialog. */
export function BudgetFields({ draft, onChange, disabled }: { draft: BudgetDraft; onChange: (d: BudgetDraft) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      <Segmented
        label={t('Budget')}
        value={draft.mode}
        disabled={disabled}
        onChange={(mode) => onChange({ ...draft, mode })}
        options={[
          { value: 'unlimited', label: t('Unlimited') },
          { value: 'limited', label: t('Set a limit') },
        ]}
      />
      {draft.mode === 'unlimited' ? (
        <p className="m-0 text-[13px] text-muted">{t('No limit: agents keep working and Deir only records the spend. Switch to Set a limit any time.')}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-3">
          <Field label={t('Monthly limit (USD)')} hint={t('A hard stop: agents pause and Horus asks you to raise it or wait.')}>
            {({ id, describedBy }) => (
              <Input id={id} aria-describedby={describedBy} inputMode="decimal" type="number" min="0.01" step="0.01" required value={draft.monthly} disabled={disabled} onChange={(e) => onChange({ ...draft, monthly: e.target.value })} />
            )}
          </Field>
          <Field label={t('Daily cap (optional)')} hint={t('Leave empty for no daily cap.')}>
            {({ id, describedBy }) => (
              <Input id={id} aria-describedby={describedBy} inputMode="decimal" type="number" min="0.01" step="0.01" value={draft.daily} disabled={disabled} onChange={(e) => onChange({ ...draft, daily: e.target.value })} />
            )}
          </Field>
        </div>
      )}
    </div>
  );
}

/** A dialog that sets a budget and calls `save`. */
export function BudgetDialog({
  open,
  onClose,
  title,
  current,
  save,
  onSaved,
  note,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  current: BudgetPolicy | null | undefined;
  save: (p: BudgetPolicy) => Promise<unknown>;
  onSaved: () => void;
  note?: string;
}) {
  const [draft, setDraft] = useState<BudgetDraft>(draftOf(current));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fill the form when the dialog opens. Not on every new `current`: a live reload while it is open would
  // wipe what the user is typing.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(draftOf(current));
      setError(null);
    }
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const { policy, error: problem } = policyOf(draft, current);
    if (!policy) {
      setError(problem ?? t('Check the budget.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await save(policy);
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
      title={title}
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
        <p className="m-0 text-[13px]">
          {t('Now:')} <b className="font-semibold text-ink">{budgetLabel(current)}</b>
        </p>
        <BudgetFields draft={draft} onChange={setDraft} disabled={busy} />
        {note ? <p className="m-0 text-xs text-muted">{note}</p> : null}
        {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
