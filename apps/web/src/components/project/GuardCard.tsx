// The project's guard rules: protected branches and which commands agents may not run. Read only here;
// a human changes them with "deir guard set" at a terminal.
import { Badge } from '../ui/badge';
import { Card, CardHeader } from '../ui/card';
import type { GuardView, ProjectOverview } from '../work/api';
import { t } from '../../lib/i18n';

const RULE_TEXT: Record<string, string> = {
  'force-push': 'Force push (rewrites remote history)',
  'reset-hard': 'git reset --hard (discards work)',
  discard: 'Discarding changes (checkout --, restore, clean -f)',
  deploy: 'Deploys and production changes',
  stash: 'git stash (can lose work)',
  'pr-merge': 'Merging a pull request (gh pr merge)',
};

export function GuardCard({ data }: { data: ProjectOverview }) {
  const guard: GuardView | null | undefined = data.guard;
  if (!guard) return null;
  return (
    <Card>
      <CardHeader
        title={t('Guard rules')}
        note={guard.source === 'project' ? t("Set for this project in .deir/project.yaml") : t("Deir's defaults")}
      />
      {guard.error ? (
        <p className="m-0 text-[13px] text-ochre">
          {t('The guard settings have a mistake, so every agent tool call is refused until it is fixed:')} {guard.error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold">{t('Protected branches')}</span>
        {guard.protected_branches.length ? (
          guard.protected_branches.map((b) => (
            <Badge key={b} tone="action" translate="no">
              {b}
            </Badge>
          ))
        ) : (
          <span className="text-[13px] text-muted">{t('None')}</span>
        )}
      </div>
      <p className="m-0 text-xs text-muted">{t('Agents may not merge, commit or push to a protected branch; it changes only through a pull request.')}</p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {guard.rules.map((r) => (
          <li key={r.id} className="flex items-start gap-3">
            <Badge tone={r.on ? 'danger' : 'neutral'} className="mt-px w-[96px] justify-center">
              {r.on ? t('Not allowed') : t('Allowed')}
            </Badge>
            <span className="flex min-w-0 flex-col">
              <span className="font-semibold">{RULE_TEXT[r.id] ? t(RULE_TEXT[r.id]) : r.label}</span>
              {r.on !== r.default_on ? <span className="text-xs text-muted">{t('Changed from the default')}</span> : null}
            </span>
          </li>
        ))}
        {guard.extra.map((e) => (
          <li key={e.pattern} className="flex items-start gap-3">
            <Badge tone="danger" className="mt-px w-[96px] justify-center">
              {t('Not allowed')}
            </Badge>
            <span className="flex min-w-0 flex-col">
              <span className="font-semibold">{e.why}</span>
              <code className="text-xs text-muted" translate="no">
                {e.pattern}
              </code>
            </span>
          </li>
        ))}
      </ul>
      <p className="m-0 text-xs text-muted">{t("Deir's own rules (secrets, approvals, hook settings, skill installs) always apply. To change these, run deir guard set in your own terminal.")}</p>
    </Card>
  );
}
