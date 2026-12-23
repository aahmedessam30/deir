// The warning on a synced project's pages when the server has its own clone too: what is shown is the
// linked laptops' data, not that clone.
import { TriangleAlert } from 'lucide-react';
import { t } from '../../lib/i18n';

export function ServerCopyNote() {
  return (
    <p role="note" className="m-0 flex items-start gap-2 rounded-btn border border-ochre px-3 py-2 text-[13px] text-ink">
      <TriangleAlert className="mt-0.5 size-4 flex-none text-ochre" aria-hidden="true" />
      <span>{t('This server also has its own copy of the project. It is not what you see here: these pages show what the linked laptops sent.')}</span>
    </p>
  );
}
