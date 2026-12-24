// Approve and reject buttons for one approval, used on Home, Approvals, Project, Budget and Skills.
// The office checks the role again for the approval's kind; people who may not decide see why instead of
// buttons. Rejecting asks for an optional note, which Horus reads back in chat.
import { Fragment, useState } from 'react';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, FormMessage } from '../ui/input';
import { errorMessage } from '../../lib/api';
import { t } from '../../lib/i18n';
import { toast } from '../../lib/toast';
import { workApi, type Approval } from './api';

export function ApprovalActions({
  approval,
  canDecide,
  onDone,
  approveLabel = t('Approve'),
  rejectLabel = t('Request changes'),
  size = 'sm',
}: {
  approval: Pick<Approval, 'id' | 'title' | 'status'>;
  canDecide: boolean;
  onDone: (a: Approval) => void;
  approveLabel?: string;
  rejectLabel?: string;
  size?: 'sm' | 'md';
}) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');

  if (approval.status !== 'pending') return null;
  if (!canDecide) return <span className="text-[13px] text-muted">{t('Your role does not decide this kind of approval.')}</span>;

  async function decide(decision: 'approve' | 'reject', n?: string) {
    setBusy(decision);
    setError(null);
    try {
      const a = await workApi.decide(approval.id, decision, n);
      setAsking(false);
      setNote('');
      toast({ kind: 'success', text: decision === 'approve' ? t('Approved: {title}', { title: approval.title }) : t('Sent back: {title}', { title: approval.title }) });
      onDone(a);
    } catch (e) {
      // The note's dialog says it beside its button; the buttons on the page have no such place.
      if (asking) setError(errorMessage(e));
      else toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="primary" size={size} disabled={busy !== null} onClick={() => decide('approve')} aria-label={`${approveLabel}: ${approval.title}`}>
        {busy === 'approve' ? t('Approving…') : approveLabel}
      </Button>
      <Button size={size} disabled={busy !== null} onClick={() => setAsking(true)} aria-label={`${rejectLabel}: ${approval.title}`}>
        {rejectLabel}
      </Button>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title={rejectLabel}
        footer={
          <>
            <Button onClick={() => setAsking(false)} disabled={busy !== null}>
              {t('Cancel')}
            </Button>
            <Button variant="danger" onClick={() => decide('reject', note.trim() || undefined)} disabled={busy !== null}>
              {busy === 'reject' ? t('Sending…') : t('Send back')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="m-0">
            {t('{title} goes back to the agent who asked. Nothing moves past this gate until a new version is approved.')
              .split(/(\{title\})/)
              .map((part, i) => (part === '{title}' ? <b key={i} className="font-semibold text-ink">{approval.title}</b> : <Fragment key={i}>{part}</Fragment>))}
          </p>
          <Field label={t('What should change (optional)')} hint={t('Recorded with the decision; Horus passes it on in chat.')}>
            {({ id, describedBy }) => (
              <textarea
                id={id}
                aria-describedby={describedBy}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                maxLength={2000}
                className="w-full rounded-btn border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              />
            )}
          </Field>
          {error ? <FormMessage kind="error">{error}</FormMessage> : null}
        </div>
      </Dialog>
    </div>
  );
}
