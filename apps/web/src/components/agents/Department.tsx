// A department as the pages draw it: its icon in its colour, and the form that adds or changes one of the
// organization's own (English and Arabic name, colour, icon).
import { BookOpen, Building2, Camera, ChartColumn, Code, Crown, Globe, Headphones, Heart, Lightbulb, Megaphone, Package, Palette, Rocket, Scale, ShieldCheck, Truck, Wallet, type LucideIcon } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { errorMessage } from '../../lib/api';
import { t } from '../../lib/i18n';
import { DEPARTMENT_PALETTE } from '../../office/floor-config';
import { useTheme } from '../../hooks/useTheme';
import { paths } from '../../lib/paths';
import { Button, ButtonLink } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, FormMessage, Input } from '../ui/input';
import { agentsApi, type DepartmentInfo } from './custom-agents-api';

/** The icons a department can have (core: DEPARTMENT_ICONS), with their names. */
const ICONS: Record<string, [LucideIcon, string]> = {
  chart: [ChartColumn, 'Chart'],
  headset: [Headphones, 'Headset'],
  book: [BookOpen, 'Book'],
  wallet: [Wallet, 'Wallet'],
  rocket: [Rocket, 'Rocket'],
  globe: [Globe, 'Globe'],
  heart: [Heart, 'Heart'],
  camera: [Camera, 'Camera'],
  scale: [Scale, 'Scale'],
  truck: [Truck, 'Truck'],
  bulb: [Lightbulb, 'Light bulb'],
  code: [Code, 'Code'],
};
const COLOUR_NAMES: Record<string, string> = { teal: 'Teal', sand: 'Sand', raspberry: 'Raspberry', steel: 'Steel blue', green: 'Green', red: 'Red', violet: 'Violet', indigo: 'Indigo' };
const BUILT_IN: Record<string, LucideIcon> = { leadership: Crown, product: Package, design: Palette, engineering: Code, quality: ShieldCheck, marketing: Megaphone, operations: Wallet };

/** The mark before a department's name. */
export function DepartmentMark({ id, icon, colour }: { id: string; icon?: string | undefined; colour: string }) {
  const Icon = (icon && ICONS[icon]?.[0]) || BUILT_IN[id] || Building2;
  return <Icon aria-hidden="true" size={17} strokeWidth={1.9} className="flex-none" style={{ color: colour }} />;
}

/** A department of the organization's own with nobody in it yet. */
export function NoAgents({ org, id }: { org: string; id: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-btn border border-dashed border-line bg-subtle px-3 py-2.5">
      <span className="text-[13px] text-ink-2">{t('No agents in this department yet.')}</span>
      <ButtonLink size="sm" to={`${paths.team(org)}#${id}`}>
        {t('Open the team')}
      </ButtonLink>
    </div>
  );
}

/** One choice of a row of swatches or icons. */
function Choice({ name, label, checked, onChange, children }: { name: string; label: string; checked: boolean; onChange: () => void; children: ReactNode }) {
  return (
    <label title={label} className={cn('relative flex size-10 cursor-pointer items-center justify-center rounded-btn border has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lapis', checked ? 'border-lapis bg-lapis-bg' : 'border-line hover:border-line-strong')}>
      <input type="radio" name={name} aria-label={label} checked={checked} onChange={onChange} className="absolute inset-0 m-0 cursor-pointer opacity-0" />
      {children}
    </label>
  );
}

const legend = 'mb-1.5 p-0 text-[13px] font-semibold text-ink-2';

/** The form of a department, inside a dialog of its own or inside "Add an agent". */
export function DepartmentForm({ org, colours, icons, start, onSaved, onCancel }: { org: string; colours: string[]; icons: string[]; start?: DepartmentInfo | undefined; onSaved: (d: DepartmentInfo) => void; onCancel: () => void }) {
  const { theme } = useTheme();
  const [f, setF] = useState({ name: start?.name ?? '', name_ar: start?.name_ar ?? '', colour: start?.colour ?? colours[0] ?? '', icon: start?.icon ?? icons[0] ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const paint = (c: string) => DEPARTMENT_PALETTE[c]?.c[theme === 'dark' ? 1 : 0] ?? 'currentColor';
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSaved((await agentsApi.saveDepartment(org, { ...f, ...(start ? { id: start.id } : {}) })).department);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('Name in English')}>{({ id }) => <Input id={id} dir="ltr" required maxLength={40} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Customer Care" />}</Field>
        <Field label={t('Name in Arabic')}>{({ id }) => <Input id={id} dir="rtl" lang="ar" required maxLength={40} value={f.name_ar} onChange={(e) => setF({ ...f, name_ar: e.target.value })} placeholder="خدمة العملاء" />}</Field>
      </div>
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className={legend}>{t('Colour')}</legend>
        <div className="flex flex-wrap gap-2">
          {colours.map((c) => (
            <Choice key={c} name="department-colour" label={t(COLOUR_NAMES[c] ?? c)} checked={f.colour === c} onChange={() => setF({ ...f, colour: c })}>
              <span aria-hidden="true" className="size-5 rounded-full" style={{ background: paint(c) }} />
            </Choice>
          ))}
        </div>
      </fieldset>
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className={legend}>{t('Icon')}</legend>
        <div className="flex flex-wrap gap-2">
          {icons.map((i) => {
            const [Icon, label] = ICONS[i] ?? [Building2, i];
            return (
              <Choice key={i} name="department-icon" label={t(label)} checked={f.icon === i} onChange={() => setF({ ...f, icon: i })}>
                <Icon aria-hidden="true" size={19} strokeWidth={1.75} style={{ color: paint(f.colour) }} />
              </Choice>
            );
          })}
        </div>
      </fieldset>
      {error ? <FormMessage kind="error">{error}</FormMessage> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" onClick={onCancel} disabled={busy}>
          {t('Cancel')}
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !f.name.trim() || !f.name_ar.trim()}>
          {start ? t('Save') : t('Create the department')}
        </Button>
      </div>
    </form>
  );
}

export function DepartmentDialog(props: Parameters<typeof DepartmentForm>[0]) {
  return (
    <Dialog open onClose={props.onCancel} title={props.start ? t('Edit the department') : t('New department')} footer={false}>
      <DepartmentForm {...props} />
    </Dialog>
  );
}
