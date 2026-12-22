// Small pieces shared by the Add project and Communications screens: step cards, stack marks, the org cartouche.
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { orgInitials } from '../../lib/format';

/** A numbered step of a form, as in the Add project mockups: lapis number, Marcellus title, a note. */
export function StepCard({ n, title, note, aside, children, className }: { n: number; title: string; note?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={`step-${n}`} className={cn('flex min-w-0 flex-col gap-3.5 rounded-card border border-line bg-surface p-5 shadow-card', className)}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="flex size-7 flex-none items-center justify-center rounded-full bg-lapis text-[13px] font-bold text-on-lapis">
            {n}
          </span>
          <div className="flex flex-col gap-px">
            <h2 id={`step-${n}`} className="m-0 font-display text-xl leading-[26px]">
              {title}
            </h2>
            {note ? <span className="text-[13px] text-muted">{note}</span> : null}
          </div>
        </div>
        {aside ? <span className="ms-auto flex flex-wrap gap-1.5">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** An organization's cartouche: its initials in a gold double-bordered oval with the bar after it. */
export function OrgCartouche({ name, standalone }: { name: string; standalone?: boolean }) {
  return (
    <span aria-hidden="true" className="inline-flex flex-none items-center gap-0.5">
      <span
        className={cn(
          'flex h-7 w-11 items-center justify-center rounded-full font-display text-[13px] tracking-[0.04em] text-ink',
          standalone ? 'border border-dashed border-line-strong text-muted' : 'border-[3px] border-double border-gold-ink',
        )}
      >
        {standalone ? '–' : orgInitials(name)}
      </span>
      {standalone ? null : <span className="h-[18px] w-0.5 flex-none rounded-[1px] bg-gold-ink" />}
    </span>
  );
}

/** A small uppercase label, as above lists and sections in the mockups. */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('text-xs font-semibold uppercase tracking-[0.05em] text-muted', className)}>{children}</span>;
}

const STACK_MARKS: Record<string, string> = {
  nextjs: 'Nx',
  html: 'HC',
  'html-css-js': 'HC',
  typescript: 'TS',
  nodejs: 'Nd',
  nestjs: 'Ns',
  'react-native': 'RN',
  aspnetcore: '.N',
  dotnet: '.N',
  postgresql: 'Pg',
  mysql: 'My',
  mongodb: 'Mo',
  redis: 'Rd',
  docker: 'Dk',
  'github-actions': 'GA',
  aws: 'AW',
  phpunit: 'PU',
  'claude-api': 'Cl',
  'openai-api': 'OA',
  threejs: '3j',
  a11y: 'A11',
  'spring-boot': 'Sb',
  go: 'Go',
  k6: 'k6',
  pytest: 'py',
  htmx: 'hx',
  'shadcn-ui': 'sh',
};

/** The two-letter mark of a stack ("Re" for React), drawn where the mockups show a logo. */
export function stackMark(id: string, label: string): string {
  const known = STACK_MARKS[id];
  if (known) return known;
  const words = label.split(/[\s/()+.-]+/).filter(Boolean);
  if (words.length >= 2 && /^[A-Z]/.test(words[1] ?? '')) return `${(words[0] ?? '').slice(0, 1)}${(words[1] ?? '').slice(0, 1)}`.toUpperCase();
  const w = words[0] ?? id;
  return `${w.slice(0, 1).toUpperCase()}${w.slice(1, 2).toLowerCase()}`;
}

/** A stack's mark in a rounded square. `on`: lapis outline (selected). */
export function StackMark({ id, label, on, size = 32 }: { id: string; label: string; on?: boolean; size?: 28 | 32 }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'box-border flex flex-none items-center justify-center border font-mono font-medium tracking-[-0.02em]',
        size === 28 ? 'size-7 rounded-[7px] text-[10.5px]' : 'size-8 rounded-lg text-xs',
        on ? 'border-lapis bg-surface text-lapis-ink' : 'border-line-strong bg-band text-ink-2',
      )}
    >
      {stackMark(id, label)}
    </span>
  );
}
