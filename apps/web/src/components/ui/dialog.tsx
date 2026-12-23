import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from './button';
import { t } from '../../lib/i18n';

/**
 * A modal dialog on the native <dialog> element (focus trap, Escape and the backdrop come from the
 * browser). Controlled: render it with open=true, close with onClose. `footer={false}`: the content has its own buttons.
 */
export function Dialog({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children?: ReactNode; footer?: ReactNode; wide?: boolean }) {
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
        <h2 id={titleId} className="m-0 font-display text-xl leading-[26px]">{title}</h2>
        {children ? <div className="text-sm text-ink-2">{children}</div> : null}
        {footer === false ? null : <div className="flex flex-wrap justify-end gap-2">{footer ?? <Button onClick={onClose}>{t('Close')}</Button>}</div>}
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
