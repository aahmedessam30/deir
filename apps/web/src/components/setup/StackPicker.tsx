// The stack picker of Add project: the whole catalog (every stack of data/stacks.yaml, by layer), with a
// search over labels, aliases and ids, layer tabs with counts, and the chosen stacks beside it, grouped by
// layer, with what showed each one (files Deir found) or who added it.
import { Check, Search, X } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { formatNumber, t, tp } from '../../lib/i18n';
import type { Catalog, CatalogStack, Layer } from './api';
import { Eyebrow, StackMark } from './common';
import { Button } from '../ui/button';

export interface ChosenStack {
  id: string;
  layer: Layer;
  label: string;
  /** detected: found in the repo's files; added: added by the person to a detected stack; picked: chosen for a new repo. */
  origin: 'detected' | 'added' | 'picked';
  evidence?: string[];
}

/** "Next.js" -> "nextjs": case and punctuation ignored, as the catalog search does. */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9+#]/g, '');
}

/** Catalog search: exact, then prefix, then inside a name; popular stacks first within a rank. */
export function searchCatalog(all: CatalogStack[], q: string): CatalogStack[] {
  const key = squash(q);
  if (!key) return all;
  const rank = (st: CatalogStack): number => {
    const names = [st.id, st.label, ...st.aliases].map(squash);
    if (names.some((n) => n === key)) return 0;
    if (names.some((n) => n.startsWith(key))) return 1;
    if (names.some((n) => n.includes(key))) return 2;
    return 3;
  };
  return all
    .map((st) => ({ st, r: rank(st) }))
    .filter((x) => x.r < 3)
    .sort((a, b) => a.r - b.r || Number(b.st.popular) - Number(a.st.popular))
    .map((x) => x.st);
}

function Tile({ st, on, onToggle, layerLabel }: { st: CatalogStack; on: boolean; onToggle: () => void; layerLabel: string }) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={cn(
        'relative box-border flex min-h-[60px] min-w-0 cursor-pointer items-center gap-2.5 rounded-[10px] border py-2.5 pe-[30px] ps-2.5 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lapis',
        on ? 'border-[1.5px] border-lapis bg-lapis-bg' : 'border-line-strong bg-surface hover:bg-subtle',
      )}
    >
      <input id={id} type="checkbox" checked={on} onChange={onToggle} className="sr-only" />
      <StackMark id={st.id} label={st.label} on={on} />
      <span className="flex min-w-0 flex-col gap-px">
        <span className={cn('text-[13px] font-semibold leading-[17px]', on ? 'text-lapis-ink' : 'text-ink')}>{st.label}</span>
        <span className="truncate text-[11.5px] leading-[15px] text-muted">{st.aliases.length ? st.aliases.slice(0, 2).join(t(', ')) : layerLabel}</span>
      </span>
      {on ? (
        <span aria-hidden="true" className="absolute end-2 top-2 flex size-[18px] items-center justify-center rounded-full bg-lapis">
          <Check className="size-3 text-on-lapis" strokeWidth={3} />
        </span>
      ) : null}
    </label>
  );
}

function Group({ title, note, stacks, chosen, onToggle, labels }: { title: string; note: string; stacks: CatalogStack[]; chosen: Set<string>; onToggle: (st: CatalogStack) => void; labels: Map<Layer, string> }) {
  if (!stacks.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <Eyebrow>{title}</Eyebrow>
        <span className="text-xs text-muted">{note}</span>
      </div>
      <div role="group" aria-label={t('{layer} stacks', { layer: title })} className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(168px,100%),1fr))]">
        {stacks.map((st) => (
          <Tile key={`${title}-${st.id}`} st={st} on={chosen.has(st.id)} onToggle={() => onToggle(st)} layerLabel={t(labels.get(st.layer) ?? st.layer)} />
        ))}
      </div>
    </div>
  );
}

export function StackPicker({
  catalog,
  chosen,
  onToggle,
  onClear,
  emptyNote,
}: {
  catalog: Catalog;
  chosen: ChosenStack[];
  onToggle: (st: CatalogStack) => void;
  onClear: () => void;
  /** Shown in the chosen list when nothing is chosen yet. */
  emptyNote: string;
}) {
  const id = useId();
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'all' | Layer>('all');
  const all = useMemo(() => catalog.layers.flatMap((g) => g.stacks), [catalog]);
  const labels = useMemo(() => new Map(catalog.layers.map((g) => [g.layer, g.label] as const)), [catalog]);
  const chosenIds = useMemo(() => new Set(chosen.map((c) => c.id)), [chosen]);
  const found = useMemo(() => searchCatalog(all, q), [all, q]);
  const popular = useMemo(() => all.filter((s) => s.popular), [all]);

  const tabs: { key: 'all' | Layer; label: string; count: number }[] = [
    { key: 'all', label: t('All'), count: all.length },
    ...catalog.layers.map((g) => ({ key: g.layer, label: t(g.label), count: g.stacks.length })),
  ];

  return (
    <div className="flex flex-wrap items-start gap-5">
      <div className="flex min-w-0 flex-col gap-4 [flex:999_1_520px]">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-q`} className="text-[13px] font-semibold text-ink-2">
            {t('Search the catalog')}
          </label>
          <div className="box-border flex h-11 items-center gap-2.5 rounded-[10px] border border-line-strong bg-surface px-3 focus-within:border-lapis has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lapis">
            <Search aria-hidden="true" className="size-4 flex-none text-muted" />
            <input
              id={`${id}-q`}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tp(all.length, 'Search {n} stack: React, Laravel, Flutter…', 'Search {n} stacks: React, Laravel, Flutter…')}
              className="h-full min-w-0 flex-auto border-0 bg-transparent p-0 text-sm text-ink outline-none"
            />
          </div>
        </div>
        {q.trim() ? null : (
          <div role="tablist" aria-label={t('Stack layers')} className="flex flex-wrap gap-2">
            {tabs.map((tb) => {
              const on = tab === tb.key;
              return (
                <button
                  key={tb.key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  aria-controls={`${id}-grid`}
                  onClick={() => setTab(tb.key)}
                  className={cn(
                    'inline-flex min-h-9 cursor-pointer items-center gap-[7px] whitespace-nowrap rounded-[18px] border px-3 text-[13px] font-semibold',
                    on ? 'border-lapis bg-lapis text-on-lapis' : 'border-line-strong bg-surface text-ink-2 hover:bg-band',
                  )}
                >
                  {tb.label}
                  <span className={cn('text-xs font-medium', on ? 'text-on-lapis' : 'text-muted')}>{formatNumber(tb.count)}</span>
                </button>
              );
            })}
          </div>
        )}
        <div id={`${id}-grid`} role="tabpanel" tabIndex={0} aria-label={t('Stacks, scrolls')} className="flex max-h-[340px] flex-col gap-4 overflow-y-auto pe-1">
          {q.trim() ? (
            found.length ? (
              <Group title={t('Matches')} note={t('{found} of {total}', { found: formatNumber(found.length), total: formatNumber(all.length) })} stacks={found} chosen={chosenIds} onToggle={onToggle} labels={labels} />
            ) : (
              <p className="m-0 text-[13px] text-muted">{t('No stack in the catalog matches “{q}”.', { q })}</p>
            )
          ) : tab === 'all' ? (
            <>
              <Group title={t('Popular')} note={tp(popular.length, '{n} most used, scroll for more', '{n} most used, scroll for more')} stacks={popular} chosen={chosenIds} onToggle={onToggle} labels={labels} />
              {catalog.layers.map((g) => (
                <Group key={g.layer} title={t(g.label)} note={tp(g.stacks.length, '{n} stack', '{n} stacks')} stacks={g.stacks} chosen={chosenIds} onToggle={onToggle} labels={labels} />
              ))}
            </>
          ) : (
            catalog.layers
              .filter((g) => g.layer === tab)
              .map((g) => <Group key={g.layer} title={t(g.label)} note={tp(g.stacks.length, '{n} stack', '{n} stacks')} stacks={g.stacks} chosen={chosenIds} onToggle={onToggle} labels={labels} />)
          )}
        </div>
        <span className="text-xs leading-[17px] text-muted">{t('Not in the catalog? Say so in the description: the project records catalog stacks only, so its agents get the right skills.')}</span>
      </div>
      <aside aria-label={t('Selected stacks')} className="box-border flex min-w-0 flex-col gap-2.5 rounded-xl border border-line bg-subtle p-4 [flex:1_1_280px]">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-semibold">{t('Selected ({n})', { n: formatNumber(chosen.length) })}</span>
          {chosen.length ? (
            <Button variant="link" onClick={onClear} className="ms-auto">
              {t('Clear all')}
            </Button>
          ) : null}
        </div>
        {chosen.length === 0 ? <p className="m-0 border-t border-line pt-2.5 text-[13px] text-muted">{emptyNote}</p> : null}
        {catalog.layers
          .filter((g) => chosen.some((c) => c.layer === g.layer))
          .map((g) => (
            <div key={g.layer} className="flex flex-col border-t border-line pt-2.5">
              <Eyebrow>{t(g.label)}</Eyebrow>
              <ul className="m-0 list-none p-0">
                {chosen
                  .filter((c) => c.layer === g.layer)
                  .map((c) => (
                    <li key={c.id} className="flex items-center gap-2.5 py-[7px]">
                      <StackMark id={c.id} label={c.label} on size={28} />
                      <span className="flex min-w-0 flex-auto flex-col gap-px">
                        <span className="text-[13px] font-semibold">{c.label}</span>
                        {c.origin === 'detected' ? (
                          c.evidence?.length ? (
                            <span dir="ltr" className="text-start font-mono text-[11.5px] text-muted [overflow-wrap:anywhere]">
                              {c.evidence.join(', ')}
                            </span>
                          ) : (
                            <span className="text-[11.5px] text-muted">{t('Found in the repo')}</span>
                          )
                        ) : (
                          <span className="text-xs font-semibold text-lapis-ink">{c.origin === 'added' ? t('Added by you') : t('Picked by you')}</span>
                        )}
                      </span>
                      <button
                        type="button"
                        aria-label={t('Remove {stack}', { stack: c.label })}
                        onClick={() => {
                          const st = all.find((s) => s.id === c.id);
                          if (st) onToggle(st);
                        }}
                        className="flex size-9 flex-none cursor-pointer items-center justify-center rounded-lg border border-line-strong bg-surface text-muted hover:text-ink"
                      >
                        <X aria-hidden="true" className="size-4" />
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
      </aside>
    </div>
  );
}
