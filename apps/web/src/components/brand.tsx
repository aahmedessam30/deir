// Deir's Pharaonic motifs: the gateway mark, the lotus frieze and the temple drawing of the sign-in
// screens. All drawn in gold-ink strokes; they never fill a background.
import { useId } from 'react';
import { cn } from '../lib/cn';
import { t } from '../lib/i18n';

/** The gateway mark (a pylon with its door). */
export function DeirMark({ size = 30, className }: { size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" className={cn('flex-none text-gold-ink', className)}>
      <path d="M5 28 8 5h16l3 23z" />
      <path d="M13 28v-8a3 3 0 0 1 6 0v8" />
      <path d="M7 10h18" />
    </svg>
  );
}

/** The mark with the name, as at the top of the sidebar. */
export function DeirLogo({ subtitle = true }: { subtitle?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <DeirMark />
      <span className="flex flex-col">
        <span className="font-display text-2xl leading-7 text-ink">Deir</span>
        {subtitle ? <span className="text-[11px] uppercase tracking-[0.06em] text-muted">{t('AI company office')}</span> : null}
      </span>
    </span>
  );
}

/** The thin lotus frieze (a repeating pattern, 14px high). */
export function LotusFrieze({ className }: { className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg aria-hidden="true" width="100%" height="14" className={cn('block h-3.5 w-full flex-none text-gold-ink opacity-80', className)}>
      <defs>
        <pattern id={`lotus-${id}`} width="28" height="14" patternUnits="userSpaceOnUse">
          <g fill="none" stroke="currentColor" strokeWidth={1} strokeLinecap="round" strokeLinejoin="round">
            <path d="M7 3C8.6 6 8.6 9 7 12C5.4 9 5.4 6 7 3Z" />
            <path d="M7 12C4.5 11 2.6 8.6 2 5.5C4.2 6.6 5.8 8.8 7 12" />
            <path d="M7 12C9.5 11 11.4 8.6 12 5.5C9.8 6.6 8.2 8.8 7 12" />
            <path d="M21 7C22.5 8.8 22.5 10.8 21 12.4C19.5 10.8 19.5 8.8 21 7Z" />
            <path d="M7 12.4Q14 9.6 21 12.4M21 12.4Q28 9.6 35 12.4M-7 12.4Q0 9.6 7 12.4" />
            <path d="M0 13.5H28" />
          </g>
        </pattern>
      </defs>
      <rect width="100%" height="14" fill={`url(#lotus-${id})`} />
    </svg>
  );
}

/** The winged sun over two papyrus columns and a lotus: the drawing of the sign-in screens. */
export function TempleDrawing({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 440 340" className={cn('block h-auto w-full max-w-[380px] text-gold-ink opacity-70', className)}>
      <g fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round">
        <circle cx="220" cy="50" r="15" />
        <circle cx="220" cy="50" r="9" />
        <path d="M204 44Q140 22 44 34M204 50Q142 36 58 46M204 56Q146 50 76 58M204 62Q152 62 100 68M44 34L58 46L76 58L100 68" />
        <path d="M236 44Q300 22 396 34M236 50Q298 36 382 46M236 56Q294 50 364 58M236 62Q288 62 340 68M396 34L382 46L364 58L340 68" />
        <path d="M52 92Q60 80 74 80H366Q380 80 388 92M52 92H388M60 104H380" />
        <path d="M74 104C76 124 92 136 94 150M134 104C132 124 116 136 114 150" />
        <path d="M89 106Q96 128 99 150M104 106V150M119 106Q112 128 109 150" />
        <path d="M93 155H115M93 160H115M93 165H115" />
        <path d="M94 150V318M114 150V318M86 318h36v8h-36z" />
        <path d="M306 104C308 124 324 136 326 150M366 104C364 124 348 136 346 150" />
        <path d="M321 106Q328 128 331 150M336 106V150M351 106Q344 128 341 150" />
        <path d="M325 155H347M325 160H347M325 165H347" />
        <path d="M326 150V318M346 150V318M318 318h36v8h-36z" />
        <path d="M220 250C230 268 230 288 220 304C210 288 210 268 220 250Z" />
        <path d="M220 304C200 300 188 284 184 262C202 270 214 284 220 304M220 304C240 300 252 284 256 262C238 270 226 284 220 304" />
        <path d="M220 304V330M40 330H400" />
      </g>
    </svg>
  );
}
