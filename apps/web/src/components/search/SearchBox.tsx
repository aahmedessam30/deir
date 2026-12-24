// The header search: type to find organizations, projects, features, sessions and agents you can see, grouped by kind.
// Ctrl+K (Cmd+K) or "/" focuses it, the arrow keys move through the results, Enter opens one, Escape closes
// the list. On a phone it is a button that opens the search over the whole screen.
import { ArrowLeft, Search, X } from 'lucide-react';
import { flushSync } from 'react-dom';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useDebounced } from '../../hooks/useDebounced';
import { api, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { intlLocale, t, tp } from '../../lib/i18n';
import { Button } from '../ui/button';
import { firstHit, GROUP_LABEL, hitPath, hitSubtitle, hitTitle, MAX_QUERY, moveActive, opensSearch, rowId, searchRows, type SearchAnswer, type SearchHit, type SearchKind, type SearchRow } from './search-logic';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
// Below Tailwind's sm breakpoint the search opens over the whole screen.
const PHONE = window.matchMedia('(max-width: 639.98px)');

type State = { status: 'idle' } | { status: 'loading' } | { status: 'done'; answer: SearchAnswer } | { status: 'error'; message: string };

export function SearchBox() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const base = useId().replace(/:/g, '');
  const listId = `${base}-list`;
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  // Phones: the search covers the screen while open.
  const [overlay, setOverlay] = useState(false);
  const [active, setActive] = useState(-1);
  const [state, setState] = useState<State>({ status: 'idle' });
  // The kind whose whole list is shown ("Show all"); null shows the best few of each.
  const [only, setOnly] = useState<SearchKind | null>(null);
  const q = useDebounced(query.trim(), 150);

  useEffect(() => {
    if (!q) {
      setState({ status: 'idle' });
      return;
    }
    const ctl = new AbortController();
    setState({ status: 'loading' });
    api<SearchAnswer>(`/api/search?q=${encodeURIComponent(q)}${only ? `&kind=${only}` : ''}`, { signal: ctl.signal })
      .then((answer) => {
        setState({ status: 'done', answer });
        setActive(firstHit(searchRows(answer.groups, only)));
        list.current?.scrollTo(0, 0);
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setState({ status: 'error', message: e instanceof ApiError && e.status === 429 ? t('Too many searches. Wait a moment and try again.') : t('Search is not available right now.') });
      });
    return () => ctl.abort();
  }, [q, only]);

  const groups = state.status === 'done' ? state.answer.groups : [];
  const rows = useMemo(() => (state.status === 'done' ? searchRows(groups, only) : []), [groups, only, state.status]);
  const found = groups.reduce((n, g) => n + g.items.length, 0);

  // Ctrl+K / Cmd+K anywhere, "/" outside a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!opensSearch(e, e.target as HTMLElement | null)) return;
      e.preventDefault();
      show(PHONE.matches);
      input.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A click outside closes the list.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Leaving the page closes the search.
  useEffect(() => {
    setOpen(false);
    setOverlay(false);
  }, [pathname]);

  // Open the search and focus the field at once, so the first key typed lands in it.
  function show(asOverlay: boolean) {
    flushSync(() => {
      if (asOverlay) setOverlay(true);
      setOpen(true);
    });
    input.current?.focus();
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    if (overlay) {
      setOverlay(false);
      if (returnFocus) trigger.current?.focus();
    }
  }

  function go(hit: SearchHit) {
    setQuery('');
    setOnly(null);
    setOpen(false);
    setOverlay(false);
    input.current?.blur();
    navigate(hitPath(hit));
  }

  function choose(row: SearchRow) {
    if (row.type === 'hit') go(row.hit);
    else setOnly(row.type === 'all' ? row.kind : null);
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      const next = moveActive(active, e.key, rows.length);
      setActive(next);
      const row = rows[next];
      if (row) document.getElementById(rowId(base, row))?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const row = rows[active] ?? rows[0];
      if (row) {
        e.preventDefault();
        choose(row);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (only && open) setOnly(null);
      else if (overlay) close(true);
      else if (open && query) setOpen(false);
      else if (query) setQuery('');
      else input.current?.blur();
    }
  }

  const tooLong = query.trim().length > MAX_QUERY;
  const showList = open && query.trim().length > 0;
  const activeRow = showList ? rows[active] : undefined;
  const standalone = t('Standalone');
  const sessionState = (s: 'working' | 'idle') => (s === 'working' ? t('Working') : t('Idle'));
  let status = '';
  if (tooLong) status = t('Use at most {n} characters.', { n: MAX_QUERY });
  else if (state.status === 'loading' || (query.trim() && query.trim() !== q)) status = t('Searching…');
  else if (state.status === 'error') status = state.message;
  else if (state.status === 'done' && !found) status = t('No matches for “{query}”.', { query: state.answer.query });

  /** "Show all" and the way back: rows of the list like the results, so the arrow keys reach them. */
  const actionRow = (row: SearchRow, label: ReactNode) => {
    const id = rowId(base, row);
    const index = rows.findIndex((r) => rowId(base, r) === id);
    return (
      <div
        id={id}
        role="option"
        aria-selected={index === active}
        onMouseDown={(e) => e.preventDefault()}
        onMouseMove={() => setActive(index)}
        onClick={() => choose(row)}
        className={cn('flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium max-sm:py-2.5', index === active ? 'bg-band text-ink' : 'text-ink-2')}
      >
        {label}
      </div>
    );
  };

  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        size="icon"
        className="ms-auto sm:hidden"
        onClick={() => show(true)}
        aria-label={t('Search')}
      >
        <Search size={20} aria-hidden="true" />
      </Button>
      <div
        ref={box}
        className={cn(
          'relative w-full max-w-[360px] sm:ms-auto lg:ms-0',
          overlay ? 'max-sm:fixed max-sm:inset-x-0 max-sm:top-0 max-sm:h-dvh max-sm:z-50 max-sm:flex max-sm:max-w-none max-sm:flex-col max-sm:gap-2 max-sm:bg-bg max-sm:p-3' : 'max-sm:hidden',
        )}
      >
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
            <input
              ref={input}
              type="search"
              role="combobox"
              aria-label={t('Search')}
              aria-expanded={showList}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeRow ? rowId(base, activeRow) : undefined}
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="go"
              value={query}
              maxLength={MAX_QUERY + 20}
              placeholder={t('Search projects, features, sessions, agents')}
              onChange={(e) => {
                setQuery(e.target.value);
                setOnly(null);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onKeyDown={onKeyDown}
              className={cn('h-9 w-full rounded-btn border border-line bg-surface ps-9 pe-3 text-[13px] text-ink placeholder:text-faint max-sm:h-11 max-sm:text-[15px]', query ? '' : 'sm:pe-14')}
            />
            <kbd aria-hidden="true" className={cn('pointer-events-none absolute end-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-line px-1.5 font-mono text-[11px] text-faint', query ? '' : 'sm:block')}>
              {MAC ? '⌘K' : 'Ctrl K'}
            </kbd>
          </div>
          {overlay ? (
            <Button variant="ghost" size="icon" className="sm:hidden" onClick={() => close(true)} aria-label={t('Close search')}>
              <X size={20} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        <div
          ref={list}
          className={cn(
            'z-30 overflow-y-auto rounded-[10px] border border-line bg-surface p-1.5 shadow-card',
            'sm:absolute sm:inset-x-0 sm:top-[calc(100%+6px)] sm:max-h-[min(70vh,520px)]',
            'max-sm:min-h-0 max-sm:flex-1',
            showList ? '' : 'hidden',
          )}
        >
          <p role="status" aria-live="polite" className={cn('m-0 px-2.5 py-2 text-[13px] text-muted', status ? '' : 'sr-only')}>
            {status || (found ? tp(found, '{n} result', '{n} results') : '')}
          </p>
          <div id={listId} role="listbox" aria-label={t('Search results')} className={cn('flex flex-col gap-1', status && !found ? 'hidden' : '')}>
            {only && !tooLong && found ? actionRow({ type: 'back' }, <><ArrowLeft size={14} aria-hidden="true" className="rtl:rotate-180" />{t('All results')}</>) : null}
            {tooLong
              ? null
              : groups.map((g) => {
                  const head = `${base}-${g.kind}`;
                  return (
                    <div key={g.kind} role="group" aria-labelledby={head} className="flex flex-col">
                      <div id={head} className="flex items-center justify-between px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-faint">
                        <span>{t(GROUP_LABEL[g.kind])}</span>
                        {g.total > g.items.length ? <span className="font-normal normal-case tracking-normal">{t('{shown} of {total}', { shown: g.items.length, total: g.total })}</span> : null}
                      </div>
                      {g.items.map((hit) => {
                        const index = rows.findIndex((r) => r.type === 'hit' && r.hit === hit);
                        const selected = index === active;
                        return (
                          <div
                            key={rowId(base, { type: 'hit', hit })}
                            id={rowId(base, { type: 'hit', hit })}
                            role="option"
                            aria-selected={selected}
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseMove={() => setActive(index)}
                            onClick={() => go(hit)}
                            className={cn('flex cursor-pointer flex-col rounded-lg px-2.5 py-1.5 max-sm:py-2.5', selected ? 'bg-band text-ink' : 'text-ink-2')}
                          >
                            <span className="truncate text-[13px] font-medium text-ink">
                              <bdi>{hitTitle(hit, intlLocale())}</bdi>
                            </span>
                            <span className="truncate text-[12px] text-muted">
                              <bdi>{hitSubtitle(hit, standalone, sessionState)}</bdi>
                            </span>
                          </div>
                        );
                      })}
                      {!only && g.total > g.items.length ? actionRow({ type: 'all', kind: g.kind, total: g.total }, t('Show all {n}', { n: g.total })) : null}
                      {only && g.total > g.items.length ? <p className="m-0 px-2.5 py-2 text-[12px] text-muted">{t('Type more to narrow the list.')}</p> : null}
                    </div>
                  );
                })}
          </div>
        </div>
      </div>
    </>
  );
}
