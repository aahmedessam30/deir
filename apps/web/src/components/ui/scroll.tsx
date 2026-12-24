// Blocks whose content can grow (feeds, inboxes, threads, tables, lists) keep a fixed most height and scroll
// inside, with the app's thin scrollbar (styles/index.css), so long data never stretches the card or the page.
// Headers and action buttons stay outside the box. Long lists render in steps: the first STEP items, then the
// next ones when the end of the box comes into view, or with the "Show more" button.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { formatNumber, t } from '../../lib/i18n';

/** How many rows a long list renders at a time. */
export const STEP = 50;

/** The most height of each kind of block, so every page keeps the same rhythm. */
export const SCROLL_MAX = {
  /** A list inside a card: Activity, Needs you, approvals, team lists. */
  list: 'max-h-[420px]',
  /** A short list beside other cards. */
  short: 'max-h-[300px]',
  /** A feed or log that runs on: Live events, threads, the inbox. */
  feed: 'max-h-[min(560px,70vh)]',
  /** A panel that takes the page's height: the Communications swimlanes. */
  tall: 'max-h-[calc(100vh-220px)] min-h-[420px]',
  /** A data table. */
  table: 'max-h-[480px]',
} as const;

/**
 * The scrolling area itself. `size` picks the most height; `table` keeps the table head in view. Focusable,
 * so the keyboard can scroll it, and named for screen readers.
 */
export function ScrollBox({
  children,
  size = 'list',
  label,
  className,
  table,
  bleed,
  style,
  as: As = 'div',
}: {
  children: ReactNode;
  size?: keyof typeof SCROLL_MAX;
  label?: string;
  className?: string;
  table?: boolean;
  /** Run the box to the card's edges (cards have 20px side padding). */
  bleed?: boolean;
  style?: CSSProperties;
  as?: 'div' | 'section';
}) {
  return (
    <As
      tabIndex={0}
      role={label ? 'region' : undefined}
      aria-label={label}
      data-scrollbox=""
      style={style}
      className={cn(
        // relative: absolutely positioned children (sr-only labels in tables) stay inside the box, or they widen the page
        'relative min-h-0 overflow-y-auto overscroll-contain',
        table && 'overflow-x-auto [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-[1] [&_thead_th]:bg-surface',
        bleed && '-mx-5 px-5',
        SCROLL_MAX[size],
        className,
      )}
    >
      {children}
    </As>
  );
}

/**
 * A scroll area that fades at the bottom and at the inline end while more is hidden there, so a reader sees
 * that the list goes on. `className` sets its overflow and most height (e.g. `overflow-auto sm:max-h-[420px]`).
 */
export function FadeScroll({ children, label, className, bleed }: { children: ReactNode; label: string; className?: string; bleed?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState({ below: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      // In right-to-left pages scrollLeft runs from 0 to negative values, so only its size counts.
      const below = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
      const end = el.scrollWidth - el.clientWidth - Math.abs(el.scrollLeft) > 1;
      setMore((m) => (m.below === below && m.end === end ? m : { below, end }));
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, []);
  return (
    <div className={cn('relative min-w-0', bleed && '-mx-5')}>
      <div ref={ref} tabIndex={0} role="region" aria-label={label} data-scrollbox="" className={cn('relative min-h-0 overscroll-contain', bleed && 'px-5', className)}>
        {children}
      </div>
      {more.below ? <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-10 bg-linear-to-t from-surface to-transparent" /> : null}
      {more.end ? <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 end-0 z-[2] w-10 bg-linear-to-l from-surface to-transparent rtl:bg-linear-to-r" /> : null}
    </div>
  );
}

/** The first `step` items, and more on demand. Starts over when the list is a different one (`resetKey`). */
export function useStepped<T>(items: readonly T[], step = STEP, resetKey?: unknown) {
  const [count, setCount] = useState(step);
  useEffect(() => setCount(step), [resetKey, step]);
  const shown = items.slice(0, count);
  const rest = Math.max(0, items.length - shown.length);
  return { shown, rest, more: () => setCount((c) => c + step), step };
}

/**
 * The end of a stepped list: loads the next step when it scrolls into view (inside its ScrollBox), and is a
 * button for the keyboard and for browsers without IntersectionObserver. Nothing when all items show.
 */
export function ShowMore({ rest, more, step = STEP, as: As = 'div' }: { rest: number; more: () => void; step?: number; as?: 'div' | 'li' | 'tr' }) {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !rest || typeof IntersectionObserver === 'undefined') return;
    const root = el.closest('[data-scrollbox]');
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && more(), { root, rootMargin: '120px' });
    io.observe(el);
    return () => io.disconnect();
  }, [rest, more]);
  if (!rest) return null;
  const button = (
    <button type="button" onClick={more} className="w-full cursor-pointer rounded-btn border-0 bg-transparent py-2.5 text-[13px] font-semibold text-lapis hover:bg-active">
      {t('Show {n} more ({rest} left)', { n: formatNumber(Math.min(step, rest)), rest: formatNumber(rest) })}
    </button>
  );
  if (As === 'tr')
    return (
      <tr ref={(n) => void (ref.current = n)}>
        <td colSpan={99} className="p-0">{button}</td>
      </tr>
    );
  if (As === 'li') return <li ref={(n) => void (ref.current = n)} className="list-none">{button}</li>;
  return <div ref={(n) => void (ref.current = n)}>{button}</div>;
}

/**
 * A list's rows, STEP at a time, with ShowMore at the end: `{items.map(render)}` becomes
 * `<Stepped items={items} as="tr">{render}</Stepped>`. Starts over when `resetKey` changes.
 */
export function Stepped<T>({ items, as = 'li', step = STEP, resetKey, children }: { items: readonly T[]; as?: 'li' | 'tr' | 'div'; step?: number; resetKey?: unknown; children: (item: T, index: number) => ReactNode }) {
  const { shown, rest, more } = useStepped(items, step, resetKey);
  return (
    <>
      {shown.map((item, i) => children(item, i))}
      <ShowMore as={as} rest={rest} more={more} step={step} />
    </>
  );
}
