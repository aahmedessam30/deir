// The organization of a page that shows one at a time: beside the page's title, only when there are several.
import type { Company } from '../lib/api';
import { t } from '../lib/i18n';
import { Select } from './ui/input';

export function OrgPicker({ list, value, onChange }: { list: Pick<Company, 'id' | 'name'>[]; value: string; onChange: (id: string) => void }) {
  if (list.length < 2) return null;
  return (
    <label className="flex min-w-0 items-center gap-2.5">
      <span className="text-[13px] font-semibold text-ink-2 max-sm:sr-only">{t('Organization')}</span>
      <Select className="w-[180px] sm:w-[240px]" value={value} onChange={(e) => onChange(e.target.value)}>
        {list.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name || c.id}
          </option>
        ))}
      </Select>
    </label>
  );
}
