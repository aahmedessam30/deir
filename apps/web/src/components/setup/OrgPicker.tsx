// The organization picker of Add project: the shared searchable list (components/OrgPicker) inside the form,
// with "No organization" (a standalone project) and a link to create a new organization.
import { ChevronDown, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { t, tp } from '../../lib/i18n';
import { paths } from '../../lib/paths';
import { OrgLine, OrgList } from '../OrgPicker';
import type { SetupOrg } from './api';
import { OrgCartouche } from './common';

/** "3 projects · git owner", or the id when it differs from the name. */
function orgLine(org: SetupOrg) {
  const code = org.git_owner ?? (org.name !== org.id ? org.id : null);
  return (
    <>
      {tp(org.projects, '{n} project', '{n} projects')}
      {code ? (
        <>
          {' · '}
          <span className="font-mono text-[11.5px]">{code}</span>
        </>
      ) : null}
    </>
  );
}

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
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const selected = value === null ? null : orgs.find((o) => o.id === value);

  useEffect(() => {
    if (!open) return;
    const onDoc = (ev: MouseEvent) => {
      if (box.current && !box.current.contains(ev.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const pick = (org: string | null) => {
    onChange(org);
    close();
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
            <OrgLine name={selected.name} big>
              {orgLine(selected)}
            </OrgLine>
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
          <OrgList
            orgs={orgs}
            value={value}
            line={orgLine}
            onPick={pick}
            onClose={close}
            extra={
              canStandalone
                ? {
                    words: `no organization standalone ${t('No organization (standalone project)')}`,
                    selected: value === null,
                    onPick: () => pick(null),
                    content: (
                      <>
                        <OrgCartouche name="" standalone />
                        <span className="flex min-w-0 flex-auto flex-col gap-px">
                          <span className={cn('text-sm font-semibold', value === null && 'text-lapis-ink')}>{t('No organization (standalone project)')}</span>
                          <span className="text-xs text-muted">
                            {t('Its own staff and budget. Move it into an organization later.')}
                            {standaloneCount ? ` ${tp(standaloneCount, '{n} project already.', '{n} projects already.')}` : ''}
                          </span>
                        </span>
                      </>
                    ),
                  }
                : undefined
            }
          />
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
