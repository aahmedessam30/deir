// Work: every work item across organizations and projects, carried to its end, in one list for every kind.
// The list itself (filters, groups, rows) is WorkList, which an organization's Work tab shows too.
import { WorkList } from '../components/features/WorkList';
import { PageHeader } from '../components/PageHeader';
import { t } from '../lib/i18n';

export default function Work() {
  return (
    <>
      <PageHeader crumbs={[{ label: t('Workspace') }, { label: t('Work') }]} title={t('Work')} description={t('Every feature, fix, docs change and design, carried to its end.')} />
      <WorkList />
    </>
  );
}
