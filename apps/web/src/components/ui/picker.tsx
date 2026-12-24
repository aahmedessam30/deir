// A choice out of a list, drawn by Deir instead of the browser's own select: each choice can have a line under it, a
// mark, a tag and a group, and a long list a search box. The list floats over the page in the top layer (a popover), so
// it never stretches a dialog or is cut off by one: under its button, or over it when there is more room above, and
// always inside the window. Up and Down move, Enter picks, Escape closes the list only; without a search box, typing
// the first letters moves to a choice.
import { Check, ChevronDown, Search } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';

export interface PickerOption {
  value: string;
  label: string;
  note?: string;
  mark?: ReactNode;
  tag?: ReactNode;
  /** Choices of one group stand together; its name shows above the first. */
  group?: string;
  /** Listed, but it cannot be picked. */
  disabled?: boolean;
}

export function Picker({
  id,
  label,
  value,
  options,
  placeholder,
  search,
  describedBy,
  disabled,
  onChange,
}: {
  id: string;
  /** What is chosen, for screen readers ("Model"). */
  label: string;
  value: string;
  options: PickerOption[];
  placeholder?: string;
  /** The search box's text; left out: no search box. */
  search?: string;
  describedBy?: string | undefined;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  /** The letters typed so far, when there is no search box, and when the last one was. */
  const typed = useRef({ letters: '', at: 0 });
  const current = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase();
    return words ? options.filter((o) => o.label.toLowerCase().includes(words)) : options;
  }, [options, q]);

  useLayoutEffect(() => {
    const pop = panel.current;
    if (!open || !pop) return;
    // Where the popover API is missing the list is a plain fixed box, over the page as well.
    if (!pop.matches(':popover-open')) pop.showPopover?.();
    const update = () => {
      const b = button.current?.getBoundingClientRect();
      const items = list.current;
      if (!b || !items) return;
      const gap = 6;
      const edge = 8;
      const wide = document.documentElement.clientWidth;
      const high = window.innerHeight;
      const below = high - b.bottom - gap - edge;
      const above = b.top - gap - edge;
      const needs = Math.min(pop.offsetHeight - items.clientHeight + items.scrollHeight, MAX_HEIGHT);
      const up = needs > below && above > below;
      const width = Math.min(Math.max(b.width, MIN_WIDTH), wide - 2 * edge);
      const rtl = getComputedStyle(pop).direction === 'rtl';
      const left = Math.min(Math.max(edge, rtl ? b.right - width : b.left), wide - edge - width);
      setPlace({ left, width, maxHeight: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, up ? above : below)), ...(up ? { bottom: high - b.top + gap } : { top: b.bottom + gap }) });
    };
    update();
    // Follow the button when the page or a dialog scrolls, but not when the list itself does.
    const onScroll = (e: Event) => (pop.contains(e.target as Node) ? undefined : update());
    window.addEventListener('resize', update);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    (input.current ?? list.current)?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const show = () => {
    setQ('');
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const pick = (o: PickerOption | undefined) => {
    if (!o || o.disabled) return;
    close();
    onChange(o.value);
  };
  /** The next choice that can be picked, or the same one. */
  const move = (by: 1 | -1) => {
    for (let i = active + by; i >= 0 && i < shown.length; i += by) if (!shown[i]!.disabled) return setActive(i);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'Enter' || (e.key === ' ' && !search)) pick(shown[active]);
    else if (e.key === 'Escape') close();
    else if (!search && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const { letters, at } = typed.current;
      typed.current = { letters: (e.timeStamp - at < 800 ? letters : '') + e.key.toLowerCase(), at: e.timeStamp };
      const i = shown.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.letters));
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const activeId = shown[active] ? `${uid}-${active}` : undefined;

  return (
    <div
      ref={box}
      className="min-w-0"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current?.label ?? placeholder ?? ''}`}
        aria-describedby={describedBy}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          show();
        }}
        className={cn('flex min-h-[42px] w-full cursor-pointer items-center gap-3 rounded-btn border bg-surface px-3 py-1.5 text-start text-sm text-ink hover:border-lapis disabled:cursor-not-allowed disabled:opacity-55', open ? 'border-lapis' : 'border-line-strong', (current?.mark || current?.note) && 'min-h-[50px]')}
      >
        {current ? <Line o={current} chosen /> : <span className="flex-auto truncate text-muted">{placeholder}</span>}
        <ChevronDown aria-hidden="true" className={cn('size-4 flex-none text-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <div
          ref={panel}
          popover="manual"
          style={place}
          className="fixed inset-auto z-50 m-0 flex flex-col overflow-hidden rounded-xl border border-line-strong bg-surface p-0 text-ink shadow-card"
        >
          {search ? (
            <div className="p-1.5 pb-0">
              <div className="flex h-10 items-center gap-2 rounded-btn border border-line-strong px-2.5 focus-within:border-lapis">
                <Search aria-hidden="true" className="size-4 flex-none text-muted" />
                <input
                  ref={input}
                  type="search"
                  role="combobox"
                  aria-label={search}
                  aria-expanded="true"
                  aria-controls={`${uid}-list`}
                  aria-activedescendant={activeId}
                  aria-autocomplete="list"
                  placeholder={search}
                  value={q}
                  onChange={(e) => {
                    const words = e.target.value;
                    setQ(words);
                    const found = options.filter((o) => o.label.toLowerCase().includes(words.trim().toLowerCase()));
                    setActive(Math.max(0, found.findIndex((o) => !o.disabled)));
                  }}
                  onKeyDown={onKey}
                  className="h-full min-w-0 flex-auto border-0 bg-transparent text-sm text-ink outline-none"
                />
              </div>
            </div>
          ) : null}
          <div
            ref={list}
            id={`${uid}-list`}
            role="listbox"
            aria-label={label}
            tabIndex={-1}
            {...(search ? {} : { 'aria-activedescendant': activeId, onKeyDown: onKey })}
            // Rows as tall as their text: the panel's height is capped, and rows that may shrink would run into each other.
            className="grid min-h-0 flex-auto auto-rows-max grid-cols-[minmax(0,1fr)] content-start gap-0.5 overflow-y-auto p-1.5 outline-none"
          >
            {shown.length ? null : <p className="m-0 px-2.5 py-3 text-[13px] text-muted">{t('Nothing matches “{q}”.', { q })}</p>}
            {shown.map((o, i) => (
              <div key={o.value} className="contents">
                {o.group && o.group !== shown[i - 1]?.group ? <div className="px-2.5 pb-1 pt-2 text-xs font-semibold text-muted">{o.group}</div> : null}
                <div
                  id={`${uid}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={o.value === value}
                  aria-disabled={o.disabled || undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(o)}
                  onMouseMove={() => (o.disabled ? undefined : setActive(i))}
                  className={cn(
                    'flex min-h-11 items-center gap-3 rounded-btn px-2.5 py-1.5 text-sm',
                    o.disabled ? 'cursor-not-allowed text-muted' : 'cursor-pointer text-ink',
                    o.value === value ? 'bg-lapis-bg' : i === active && !o.disabled && 'bg-band',
                    i === active && !o.disabled && 'outline outline-2 -outline-offset-2 outline-lapis/40',
                  )}
                >
                  <Line o={o} />
                  {o.value === value ? <Check aria-hidden="true" className="size-4 flex-none text-lapis-ink" /> : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The list's tallest and shortest height, and its narrowest width (a narrow button still gets a readable list). */
const MAX_HEIGHT = 380;
const MIN_HEIGHT = 140;
const MIN_WIDTH = 240;

function Line({ o, chosen }: { o: PickerOption; chosen?: boolean }) {
  return (
    <>
      {o.mark}
      <span className="flex min-w-0 flex-auto flex-col text-start">
        <span className={cn('truncate', !o.disabled && 'font-semibold')}>{o.label}</span>
        {o.note ? <span className="text-xs leading-4 text-muted">{o.note}</span> : null}
      </span>
      {chosen ? null : o.tag}
    </>
  );
}
