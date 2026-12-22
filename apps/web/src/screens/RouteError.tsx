import { isRouteErrorResponse, useRouteError } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Button, ButtonLink } from '../components/ui/button';
import { t } from '../lib/i18n';
import { paths } from '../lib/paths';

/**
 * What a route shows when its screen throws while rendering or loading, in place of React Router's English
 * developer page. Under the app shell the sidebar stays; a failed lazy screen (an old tab after an update)
 * is fixed by reloading.
 */
export default function RouteError() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : error instanceof Error ? error.message : '';
  return (
    <div className="p-6">
      <PageHeader title={t('Something went wrong on this page')} description={t('Reload the page. If it keeps happening, restart the office with deir service restart.')} />
      {detail ? (
        <pre dir="ltr" className="m-0 mb-4 max-h-40 overflow-auto rounded-md bg-band p-3 text-start font-mono text-xs text-ink-2">
          {detail}
        </pre>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => window.location.reload()}>
          {t('Reload')}
        </Button>
        <ButtonLink to={paths.home()} variant="secondary">
          {t('Go home')}
        </ButtonLink>
      </div>
    </div>
  );
}
