// Home's Updates card: how many projects have agent files an update would change, and how many miss skills.
// When nothing is behind it is one small line. It loads on its own, so Home never waits for it.
import { CircleCheck, RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { useApi } from '../../hooks/useApi';
import { t, tp } from '../../lib/i18n';
import { paths } from '../../lib/paths';
import { ButtonLink } from '../ui/button';
import { Card } from '../ui/card';
import { useLiveReload } from '../work/ui';
import { updatesApi } from './api';

export function UpdatesCard() {
  const { phone } = useAuth();
  const { data, reload } = useApi(() => updatesApi.counts(), []);
  useLiveReload(reload);
  const c = data?.counts;
  if (!c?.projects) return null;
  if (!c.outdated && !c.missing_skills) {
    const line = (
      <>
        <CircleCheck size={15} className="text-malachite" aria-hidden="true" />
        {t('All projects are up to date')}
      </>
    );
    const look = 'm-0 inline-flex items-center gap-1.5 self-start text-[13px] text-muted';
    return phone ? (
      <p className={look}>{line}</p>
    ) : (
      <Link to={paths.updates()} className={`${look} no-underline hover:text-ink`}>
        {line}
      </Link>
    );
  }
  const lines = [
    c.outdated ? tp(c.outdated, '{n} project has out-of-date agents', '{n} projects have out-of-date agents') : '',
    c.missing_skills ? tp(c.missing_skills, '{n} project is missing skills', '{n} projects are missing skills') : '',
  ].filter(Boolean);
  return (
    <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-3 py-4">
      <span aria-hidden="true" className="flex size-10 flex-none items-center justify-center rounded-btn bg-lapis-bg text-lapis-ink">
        <RefreshCw size={19} />
      </span>
      <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
        <h2 className="m-0 font-display text-xl leading-[26px]">{t('Updates')}</h2>
        <span className="text-[13px] text-ink-2">{lines.join(' · ')}</span>
      </div>
      {phone ? (
        <span className="text-[13px] text-muted">{t('Update them from the computer.')}</span>
      ) : (
        <ButtonLink to={paths.updates()} variant="primary">
          {t('Review updates')}
        </ButtonLink>
      )}
    </Card>
  );
}
