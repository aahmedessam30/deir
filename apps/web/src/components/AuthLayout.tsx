// The two-column frame of the sign-in screens (Login, Setup, Forgot and Reset password): the brand panel
// with the temple drawing on one side, the form on the other. On phones the brand panel shrinks to a
// header.
import type { ReactNode } from 'react';
import { DeirMark, LotusFrieze, TempleDrawing } from './brand';
import { ThemeToggle } from './ThemeToggle';
import { t, currentLocale } from '../lib/i18n';

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-wrap bg-bg text-ink">
      <section aria-label="Deir" className="flex min-h-0 flex-[1_1_520px] flex-col gap-7 border-line bg-bg px-6 pb-6 pt-8 md:min-h-[420px] md:border-e md:px-16 md:pb-10 md:pt-14">
        <div className="flex items-center gap-3">
          <DeirMark size={40} />
          <span className="font-display text-[30px] leading-[34px]">Deir</span>
          <ThemeToggle className="ms-auto" />
        </div>
        <div className="hidden min-h-0 flex-auto items-center justify-center md:flex">
          <TempleDrawing />
        </div>
        <div className="hidden max-w-[440px] flex-col gap-4 md:flex">
          <p className="m-0 font-display text-[44px] leading-[52px] text-ink">{t('The office where your AI company works.')}</p>
          <p className="m-0 text-base leading-[25px] text-muted">{t('Your agents work in Claude Code and other coding tools. You decide at the gates, from here or from your phone.')}</p>
          {currentLocale() === 'en' ? (
            // The Arabic line is a second voice of the English page; in Arabic the tagline above already says it.
            <p lang="ar" dir="rtl" className="m-0 font-arabic text-base leading-[26px] text-muted">
              المكتب الذي تعمل فيه شركتك من وكلاء الذكاء الاصطناعي.
            </p>
          ) : null}
        </div>
        <div className="hidden flex-col gap-3.5 md:flex">
          <div className="-mx-16">
            <LotusFrieze />
          </div>
          <span className="text-xs text-muted">{t('Every company you run, in one office.')}</span>
        </div>
      </section>
      <main className="flex min-w-0 flex-[1_1_520px] items-start justify-center px-6 py-8 md:items-center md:px-10 md:py-14">
        <div className="flex w-full max-w-[440px] flex-col gap-6">{children}</div>
      </main>
    </div>
  );
}

/** The title block of an auth screen. */
export function AuthTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h1 className="m-0 font-display text-[34px] leading-10">{title}</h1>
      {children ? <p className="m-0 text-muted">{children}</p> : null}
    </div>
  );
}

/** A grey info panel (as under the forms of the mockups). */
export function InfoPanel({ title, children, icon }: { title: ReactNode; children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-xl border border-line bg-subtle p-4">
      {icon}
      <div className="flex flex-col gap-1">
        <span className="font-semibold">{title}</span>
        <span className="text-[13px] leading-[19px] text-muted">{children}</span>
      </div>
    </div>
  );
}
