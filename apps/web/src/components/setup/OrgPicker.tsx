// The organization picker of Add project: a searchable dropdown that scales to any number of
// organizations. Recent (the ones used last on this browser), every organization, "No organization"
// (a standalone project) and a link to create a new organization. A combobox: type to filter by name,
// id or git owner; Up and Down move, Enter picks, Escape closes.
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { t, tp } from '../../lib/i18n';
import { paths } from '../../lib/paths';
import type { SetupOrg } from './api';
import { OrgCartouche } from './common';

const RECENT_KEY = 'deir:recent-orgs';
const STANDALONE = '\u0000standalone';

/** The organizations used last on this browser, newest first. */
export function recentOrgs(): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

/** Remember an organization as used (after a project was added to it). */
export function rememberOrg(id: string): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentOrgs().filter((x) => x !== id)].slice(0, 5)));
  } catch {
    // private mode: nothing to remember
  }
}

function projectsLabel(n: number): string {
  return tp(n, '{n} project', '{n} projects');
}

function OrgLine({ org, big, selected }: { org: SetupOrg; big?: boolean; selected?: boolean }) {
  return (
    <span className="flex min-w-0 flex-auto flex-col gap-px text-start">
      <span className={cn('font-semibold', big ? 'text-[15px]' : 'text-sm', selected && 'text-lapis-ink')}>{org.name}</span>
      <span className="truncate text-xs leading-4 text-muted">
        {projectsLabel(org.projects)}
        {org.git_owner ? (
          <>
            {' · '}
            <span className="font-mono text-[11.5px]">{org.git_owner}</span>
          </>
        ) : org.name !== org.id ? (
          <>
            {' · '}
            <span className="font-mono text-[11.5px]">{org.id}</span>
          </>
        ) : null}
      </span>
    </span>
  );
}

type Row = { key: string; org: SetupOrg | null; section?: string };

/**
 * value: an organization id, null for standalone, or undefined while nothing is picked.
 * canStandalone: offer "No organization" (only the workspace owner adds standalone projects).
 */
export function OrgPicker({
  orgs,
  value,
  onChange,
  canStandalone,
  standaloneCount = 0,
}: {
  orgs: SetupOrg[];
  value: string | null | undefined;
  onChange: (org: string | null) => void;
  canStandalone: boolean;
  standaloneCount?: number;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const recent = useMemo(() => recentOrgs(), [open]);

  const rows = useMemo<Row[]>(() => {
    const needle = q.trim().toLowerCase();
    const match = (o: SetupOrg) => !needle || [o.name, o.id, o.git_owner ?? ''].some((s) => s.toLowerCase().includes(needle));
    const out: Row[] = [];
    if (!needle) {
      const rec = recent.map((r) => orgs.find((o) => o.id === r)).filter((o): o is SetupOrg => !!o).slice(0, 3);
      rec.forEach((o, i) => out.push({ key: `r-${o.id}`, org: o, ...(i === 0 ? { section: 'Recent' } : {}) }));
    }
    const all = orgs.filter(match).sort((a, b) => a.name.localeCompare(b.name));
    all.forEach((o, i) => out.push({ key: `a-${o.id}`, org: o, ...(i === 0 ? { section: needle ? 'Matches' : 'All organizations' } : {}) }));
    if (canStandalone && (!needle || 'no organization standalone'.includes(needle) || t('No organization (standalone project)').toLowerCase().includes(needle))) out.push({ key: STANDALONE, org: null });
    return out;
  }, [orgs, q, recent, canStandalone]);

  const selected = value === null ? null : orgs.find((o) => o.id === value);

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, rows.findIndex((r) => (r.org ? r.org.id === value : value === null))));
    search.current?.focus();
    const onDoc = (ev: MouseEvent) => {
      if (box.current && !box.current.contains(ev.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
    // runs when the list opens only
  }, [open]);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (row: Row | undefined) => {
    if (!row) return;
    onChange(row.org ? row.org.id : null);
    setOpen(false);
    setQ('');
    button.current?.focus();
  };

  const onKey = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      setActive((a) => Math.min(rows.length - 1, a + 1));
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      pick(rows[active]);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      setOpen(false);
      button.current?.focus();
    }
  };

  return (
    <div ref={box} className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={`${id}-combo`} className="text-[13px] font-semibold text-ink-2">
        {t('Organization')}
      </label>
      <button
        ref={button}
        id={`${id}-combo`}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-pop`}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'flex min-h-[52px] w-full cursor-pointer items-center gap-3 rounded-[10px] border bg-surface px-3 py-1.5 text-start text-ink',
          open ? 'border-[1.5px] border-lapis' : 'border-line-strong',
        )}
      >
        {selected ? (
          <>
            <OrgCartouche name={selected.name} />
            <OrgLine org={selected} big />
          </>
        ) : value === null ? (
          <>
            <OrgCartouche name="" standalone />
            <span className="flex min-w-0 flex-auto flex-col gap-px">
              <span className="text-[15px] font-semibold">{t('No organization (standalone project)')}</span>
              <span className="text-xs text-muted">{t('Its own staff and budget')}</span>
            </span>
          </>
        ) : (
          <span className="flex-auto text-muted">{t('Choose an organization')}</span>
        )}
        <ChevronDown aria-hidden="true" className={cn('size-4 flex-none text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <div id={`${id}-pop`} className="flex flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-card">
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
                aria-activedescendant={rows[active] ? `${id}-opt-${active}` : undefined}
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
              <span className="whitespace-nowrap text-xs text-muted">
                {tp(orgs.length, '{n} organization', '{n} organizations')}
              </span>
            </div>
          </div>
          <div ref={list} id={`${id}-list`} role="listbox" aria-label={t('Organizations')} tabIndex={-1} className="flex max-h-80 flex-col gap-0.5 overflow-y-auto px-1.5 pb-2">
            {rows.length === 0 ? <p className="m-0 px-2.5 py-3 text-[13px] text-muted">{t('No organization matches “{q}”.', { q })}</p> : null}
            {rows.map((row, i) => {
              const isSel = row.org ? row.org.id === value : value === null;
              return (
                <div key={row.key} className="contents">
                  {row.section ? <div className="px-2.5 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">{t(row.section)}</div> : null}
                  {row.key === STANDALONE ? <div className="mx-2 my-1 border-t border-line" /> : null}
                  <div
                    id={`${id}-opt-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={isSel}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(row)}
                    onMouseMove={() => setActive(i)}
                    className={cn(
                      'relative box-border flex min-h-[52px] cursor-pointer items-center gap-3 rounded-btn px-2.5 py-1.5',
                      isSel ? 'bg-lapis-bg' : i === active ? 'bg-band' : 'bg-transparent',
                      i === active && 'outline outline-2 -outline-offset-2 outline-lapis/40',
                    )}
                  >
                    {row.org ? (
                      <>
                        <OrgCartouche name={row.org.name} />
                        <OrgLine org={row.org} selected={isSel} />
                      </>
                    ) : (
                      <>
                        <OrgCartouche name="" standalone />
                        <span className="flex min-w-0 flex-auto flex-col gap-px">
                          <span className={cn('text-sm font-semibold', isSel && 'text-lapis-ink')}>{t('No organization (standalone project)')}</span>
                          <span className="text-xs text-muted">
                            {t('Its own staff and budget. Move it into an organization later.')}
                            {standaloneCount ? ` ${tp(standaloneCount, '{n} project already.', '{n} projects already.')}` : ''}
                          </span>
                        </span>
                      </>
                    )}
                    {isSel ? <Check aria-hidden="true" className="size-4 flex-none text-lapis-ink" /> : null}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex flex-col gap-1.5 border-t border-line p-2.5">
            <Link to={paths.addOrganization()} className="inline-flex items-center gap-2 text-[13px] font-semibold text-lapis-ink no-underline">
              <Plus aria-hidden="true" className="size-4" />
              {t('Create new organization')}
            </Link>
            <span className="text-xs text-muted">{t('Opens Add organization. Come back here to add the project to it.')}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
