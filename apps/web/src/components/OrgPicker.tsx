// Choosing an organization, the same everywhere and for any number of them: a searchable list with the ones
// opened last first. OrgSwitcher is the button beside a page's title, OrgListDialog the sidebar's full list,
// and Add project (setup/OrgPicker) shows the same list inside its form. Type to filter by name, id or git
// owner; Up and Down move, Enter picks, Escape closes.
import { Check, ChevronDown, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Company } from '../lib/api';
import { cn } from '../lib/cn';
import { t, tp } from '../lib/i18n';
import { matchOrgs, recentFirst, recentOrgs, type OrgOption } from '../lib/org-list';
import { OrgCartouche } from './setup/common';
import { Dialog } from './ui/dialog';

/** An extra choice at the end of the list ("No organization"), or before it ("All organizations"), found by any of its words. */
export interface ExtraChoice {
  words: string;
  first?: boolean;
  selected: boolean;
  content: ReactNode;
  onPick: () => void;
}

/** The search box and the list under it. `line` is what a row says under the organization's name. */
export function OrgList<O extends OrgOption>({
  orgs,
  value,
  line,
  extra,
  onPick,
  onClose,
}: {
  orgs: O[];
  value: string | null | undefined;
  line: (org: O) => ReactNode;
  extra?: ExtraChoice | undefined;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [q, setQ] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const section = (name: string, of: O[]) => of.map((org, i) => ({ org, section: i === 0 ? name : '' }));
    const text = q.trim();
    if (text) return section('Matches', matchOrgs(orgs, text));
    const { recent, rest } = recentFirst(orgs, recentOrgs());
    return [...section('Recent', recent), ...section(recent.length ? 'Other organizations' : 'All organizations', rest)];
  }, [orgs, q]);
  const showExtra = extra && extra.words.toLowerCase().includes(q.trim().toLowerCase());
  const count = rows.length + (showExtra ? 1 : 0);
  // The rows' places in the list: one later when the extra choice comes first.
  const lead = showExtra && extra.first ? 1 : 0;
  const extraAt = lead ? 0 : rows.length;
  const [active, setActive] = useState(() => {
    if (extra?.selected) return extraAt;
    const at = rows.findIndex((r) => r.org.id === value);
    return at < 0 ? 0 : at + lead;
  });

  useEffect(() => search.current?.focus(), []);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (i: number) => {
    if (showExtra && i === extraAt) return extra.onPick();
    const row = rows[i - lead];
    if (row) onPick(row.org.id);
  };
  const onKey = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'ArrowDown') setActive((a) => Math.min(count - 1, a + 1));
    else if (ev.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
    else if (ev.key === 'Enter') pick(active);
    else if (ev.key === 'Escape') {
      ev.stopPropagation();
      onClose();
    } else return;
    ev.preventDefault();
  };
  const option = (i: number, selected: boolean, content: ReactNode) => (
    <div
      id={`${id}-opt-${i}`}
      data-index={i}
      role="option"
      aria-selected={selected}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => pick(i)}
      onMouseMove={() => setActive(i)}
      className={cn(
        'relative box-border flex min-h-[52px] cursor-pointer items-center gap-3 rounded-btn px-2.5 py-1.5',
        selected ? 'bg-lapis-bg' : i === active ? 'bg-band' : 'bg-transparent',
        i === active && 'outline outline-2 -outline-offset-2 outline-lapis/40',
      )}
    >
      {content}
      {selected ? <Check aria-hidden="true" className="size-4 flex-none text-lapis-ink" /> : null}
    </div>
  );

  return (
    <>
      <div className="px-2.5 pb-1.5 pt-2.5">
        <div className="relative box-border flex h-[42px] items-center gap-2 rounded-btn border border-line-strong bg-surface px-2.5 focus-within:border-lapis has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lapis">
          <Search aria-hidden="true" className="size-4 flex-none text-muted" />
          <label htmlFor={`${id}-search`} className="sr-only">
            {t('Search organizations')}
          </label>
          <input
            ref={search}
            id={`${id}-search`}
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={active < count ? `${id}-opt-${active}` : undefined}
            aria-autocomplete="list"
            placeholder={t('Search organizations')}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
            className="h-full min-w-0 flex-auto border-0 bg-transparent text-sm text-ink outline-none"
          />
          <span className="whitespace-nowrap text-xs text-muted">{tp(orgs.length, '{n} organization', '{n} organizations')}</span>
        </div>
      </div>
      <div ref={list} id={`${id}-list`} role="listbox" aria-label={t('Organizations')} tabIndex={-1} className="flex max-h-[372px] flex-col gap-0.5 overflow-y-auto px-1.5 pb-2">
        {count === 0 ? <p className="m-0 px-2.5 py-3 text-[13px] text-muted">{t('No organization matches “{q}”.', { q })}</p> : null}
        {lead && extra ? option(extraAt, extra.selected, extra.content) : null}
        {rows.map(({ org, section }, i) => {
          const selected = org.id === value;
          return (
            <div key={org.id} className="contents">
              {section ? <div className="px-2.5 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">{t(section)}</div> : null}
              {option(
                i + lead,
                selected,
                <>
                  <OrgCartouche name={org.name} />
                  <OrgLine name={org.name} selected={selected}>
                    {line(org)}
                  </OrgLine>
                </>,
              )}
            </div>
          );
        })}
        {showExtra && !lead ? (
          <>
            <div className="mx-2 my-1 border-t border-line" />
            {option(extraAt, extra.selected, extra.content)}
          </>
        ) : null}
      </div>
    </>
  );
}

/** An organization's name with a line under it. */
export function OrgLine({ name, big, selected, children }: { name: string; big?: boolean; selected?: boolean; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-auto flex-col gap-px text-start">
      <span className={cn('truncate font-semibold', big ? 'text-[15px]' : 'text-sm', selected && 'text-lapis-ink')}>{name}</span>
      <span className="truncate text-xs leading-4 text-muted">{children}</span>
    </span>
  );
}

const agentsLine = (c: Company) => tp(c.agents, '{n} agent', '{n} agents');
const named = (list: Company[]) => list.map((c) => ({ ...c, name: c.name || c.id }));

/** The organization of a page that shows one at a time, at the far end of the title's row; only when there are several.
 *  With `all` (its label), the page can also show every organization: the value is then ''. */
export function OrgSwitcher({ list, value, all, line = agentsLine, onChange }: { list: Company[]; value: string; all?: string; line?: (c: Company) => ReactNode; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const orgs = useMemo(() => named(list), [list]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  if (orgs.length < 2) return null;
  const current = orgs.find((o) => o.id === value);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const choose = (id: string) => {
    onChange(id);
    close();
  };
  return (
    <div
      ref={box}
      className="relative min-w-0 flex-none"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={current ? t('Organization: {name}. Change it', { name: current.name }) : t('Choose an organization')}
        onClick={() => setOpen((o) => !o)}
        className={cn('flex h-12 w-[190px] cursor-pointer items-center gap-2 rounded-[10px] border bg-surface px-3 text-ink hover:border-lapis sm:w-[260px]', open ? 'border-lapis' : 'border-line-strong')}
      >
        {current ? (
          <OrgLine name={current.name}>{line(current)}</OrgLine>
        ) : all ? (
          <OrgLine name={all}>{tp(orgs.length, '{n} organization', '{n} organizations')}</OrgLine>
        ) : (
          <span className="flex-auto truncate text-start text-sm text-muted">{t('Choose an organization')}</span>
        )}
        <ChevronDown aria-hidden="true" className={cn('size-4 flex-none text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <div className="absolute end-0 top-full z-30 mt-1.5 w-[min(360px,calc(100vw-32px))] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-card">
          <OrgList
            orgs={orgs}
            value={value}
            line={line}
            {...(all ? { extra: { words: all, first: true, selected: !value, content: <span className="flex-auto text-start text-sm font-semibold">{all}</span>, onPick: () => choose('') } } : {})}
            onClose={close}
            onPick={choose}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Every organization, with search (the sidebar's "Show all"). */
export function OrgListDialog({ open, list, value, onPick, onClose }: { open: boolean; list: Company[]; value: string | null; onPick: (id: string) => void; onClose: () => void }) {
  const orgs = useMemo(() => named(list), [list]);
  return (
    <Dialog open={open} onClose={onClose} title={t('Organizations')}>
      {open ? (
        <div className="-mx-2.5">
          <OrgList orgs={orgs} value={value} line={agentsLine} onPick={onPick} onClose={onClose} />
        </div>
      ) : null}
    </Dialog>
  );
}
