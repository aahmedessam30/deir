import { PageHeader } from '../components/PageHeader';
import { ButtonLink } from '../components/ui/button';
import { paths } from '../lib/paths';
import { t } from '../lib/i18n';

export default function NotFound() {
  return (
    <>
      <PageHeader title={t('Nothing here')} description={t('This page does not exist in the office.')} />
      <div>
        <ButtonLink to={paths.home()} variant="primary">
          {t('Go home')}
        </ButtonLink>
      </div>
    </>
  );
}
