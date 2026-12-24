// Draws the toasts of lib/toast.ts at the top of the screen, above everything. A modal <dialog> covers the
// page and makes the rest inert, so while one is open the toasts are drawn inside it; the popover puts them
// in the browser's top layer, so nothing covers or clips them.
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';
import { currentToasts, dismissToast, holdToasts, resumeToasts, subscribeToasts } from '../../lib/toast';

const host = (): HTMLElement => [...document.querySelectorAll<HTMLElement>('dialog:modal')].at(-1) ?? document.body;

export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, currentToasts);
  const [parent, setParent] = useState<HTMLElement>(host);
  const box = useRef<HTMLDivElement>(null);
  const some = toasts.length > 0;

  // Follow the dialogs while a toast shows: one that closes must not take the message with it.
  useEffect(() => {
    if (!some) return;
    const follow = () => setParent(host());
    follow();
    const seen = new MutationObserver(follow);
    seen.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    return () => seen.disconnect();
  }, [some]);

  useEffect(() => {
    const el = box.current;
    // The dialog of the last toast may be gone from the page; `follow` then picks a new place, and this runs again.
    if (el?.isConnected && !el.matches(':popover-open')) el.showPopover?.();
  }, [some, parent]);

  if (!some) return null;
  return createPortal(
    <div
      ref={box}
      popover="manual"
      onPointerEnter={holdToasts}
      onPointerLeave={resumeToasts}
      onFocus={holdToasts}
      onBlur={resumeToasts}
      className="pointer-events-none fixed inset-x-0 bottom-auto top-0 m-0 mx-auto flex w-[min(460px,100vw)] max-w-none flex-col gap-2 overflow-visible border-0 bg-transparent px-4 pb-4 pt-[max(16px,env(safe-area-inset-top))]"
    >
      {toasts.map((x) => (
        <div
          key={x.id}
          role={x.kind === 'error' ? 'alert' : 'status'}
          className={cn(
            'toast-in pointer-events-auto flex items-start gap-3 rounded-card border border-s-4 border-line-strong bg-surface py-3 pe-2 ps-3.5 text-sm text-ink shadow-[0_8px_28px_rgba(15,17,21,0.22)]',
            x.kind === 'error' ? 'border-s-ochre' : 'border-s-malachite',
          )}
        >
          {x.kind === 'error' ? <CircleAlert size={20} className="mt-px flex-none text-ochre" aria-hidden="true" /> : <CircleCheck size={20} className="mt-px flex-none text-malachite" aria-hidden="true" />}
          <span className="min-w-0 flex-1 whitespace-pre-line [overflow-wrap:anywhere]" dir="auto">
            {x.text}
            {x.link ? (
              <>
                {' '}
                <a href={x.link.href} target="_blank" rel="noreferrer" className="font-semibold">
                  {x.link.label}
                </a>
              </>
            ) : null}
          </span>
          <button
            type="button"
            onClick={() => {
              dismissToast(x.id);
              resumeToasts();
            }}
            aria-label={t('Close')}
            className="-my-2 flex size-9 flex-none cursor-pointer items-center justify-center rounded-btn border-0 bg-transparent p-0 text-muted hover:bg-band hover:text-ink"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>,
    parent,
  );
}
