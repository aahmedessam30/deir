// One command on a line, with a button that copies it.
import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '../../lib/i18n';
import { Button } from './button';

export function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState<boolean | 'failed'>(false);
  // The tick (or the failure) shows for a moment; the timer goes with the component.
  useEffect(() => {
    if (done === false) return;
    const id = setTimeout(() => setDone(false), done === true ? 1500 : 4000);
    return () => clearTimeout(id);
  }, [done]);
  return (
    <div className="flex items-center gap-2 rounded-btn border border-line bg-subtle px-3 py-2">
      <code dir="ltr" className="min-w-0 flex-auto text-start text-[12.5px] [overflow-wrap:anywhere]">
        {text}
      </code>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('Copy the command')}
        onClick={() => {
          if (!navigator.clipboard) return setDone('failed');
          navigator.clipboard.writeText(text).then(
            () => setDone(true),
            () => setDone('failed'),
          );
        }}
      >
        {done === true ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
      </Button>
      <span role="status" className={done === 'failed' ? 'text-xs text-ochre' : 'sr-only'}>
        {done === 'failed' ? t('Copy failed: select the command and copy it yourself.') : done ? t('Copied') : ''}
      </span>
    </div>
  );
}
