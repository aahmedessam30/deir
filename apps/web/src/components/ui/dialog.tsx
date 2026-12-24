import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button } from './button';
import { t } from '../../lib/i18n';

/**
 * A modal dialog on the native <dialog> element (focus trap, Escape and the backdrop come from the
 * browser). Controlled: render it with open=true, close with onClose. `sub`: a line under the title, with a close button beside them. `footer={false}`: the content has its own buttons.
 */
export function Dialog({ open, onClose, title, sub, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; sub?: ReactNode; children?: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Escape fires cancel and then close: handle it once, and let the open prop close the element.
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className={`m-auto ${wide ? 'w-[min(760px,calc(100vw-24px))]' : 'w-[min(440px,calc(100vw-32px))]'} rounded-card border border-line bg-surface p-0 text-ink shadow-card backdrop:bg-[rgba(15,17,21,0.45)]`}
    >
      <div className="flex flex-col gap-4 p-5">
        {sub ? (
          <div className="flex items-start gap-3">
            <div className="flex min-w-0 flex-auto flex-col gap-0.5">
              <h2 id={titleId} className="m-0 font-display text-2xl leading-[30px]">{title}</h2>
              <p className="m-0 text-[13px] text-muted">{sub}</p>
            </div>
            <Button variant="ghost" className="-me-2 -mt-1 size-9 min-h-0 flex-none p-0" aria-label={t('Close')} onClick={onClose}>
              <X aria-hidden="true" size={18} />
            </Button>
          </div>
        ) : (
          <h2 id={titleId} className="m-0 font-display text-xl leading-[26px]">{title}</h2>
        )}
        {children ? <div className="text-sm text-ink-2">{children}</div> : null}
        {footer === false ? null : <div className={`flex flex-wrap justify-end gap-2${sub ? ' border-t border-line pt-4' : ''}`}>{footer ?? <Button onClick={onClose}>{t('Close')}</Button>}</div>}
      </div>
    </dialog>
  );
}

/** Ask before a destructive step. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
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
          <Button variant="danger" onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
