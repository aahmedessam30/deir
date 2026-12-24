import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '../lib/cn';
import { t } from '../lib/i18n';

export interface Crumb {
  label: string;
  to?: string;
}

/** The top of a screen: breadcrumb, Marcellus title, a line of context and actions on the right.
 *  `picker` sits at the far end of the title's own row. */
export function PageHeader({ title, description, crumbs, actions, picker }: { title: ReactNode; description?: ReactNode; crumbs?: Crumb[]; actions?: ReactNode; picker?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end gap-4">
      <div className={cn('flex min-w-0 flex-col gap-1', picker && 'w-full')}>
        {crumbs?.length ? (
          <nav aria-label={t('Breadcrumb')} className="flex flex-wrap items-center gap-2 text-[13px]">
            {crumbs.map((c, i) => (
              <Fragment key={`${c.label}-${i}`}>
                {i > 0 ? (
                  <span aria-hidden="true" className="text-faint">
                    /
                  </span>
                ) : null}
                {c.to ? (
                  <Link to={c.to} className="text-muted no-underline hover:text-ink">
                    {c.label}
                  </Link>
                ) : (
                  <span aria-current="page" className="text-ink-2">
                    {c.label}
                  </span>
                )}
              </Fragment>
            ))}
          </nav>
        ) : null}
        <div className="flex items-center justify-between gap-4">
          <h1 className="m-0 min-w-0 font-display text-[34px] leading-10">{title}</h1>
          {picker}
        </div>
        {description ? <p className="m-0 text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="ms-auto flex flex-wrap gap-2.5">{actions}</div> : null}
    </header>
  );
}
