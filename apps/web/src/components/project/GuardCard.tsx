// The project's guard rules: protected branches and which commands agents may not run. Read only here;
// a human changes them with "deir guard set" at a terminal.
import { Badge } from '../ui/badge';
import { Card, CardHeader } from '../ui/card';
import type { GuardSource, GuardView, ProjectOverview } from '../work/api';
import { t } from '../../lib/i18n';

const RULE_TEXT: Record<string, string> = {
  'force-push': 'Force push (rewrites remote history)',
  'reset-hard': 'git reset --hard (discards work)',
  discard: 'Discarding changes (checkout --, restore, clean -f)',
  deploy: 'Deploys and production changes',
  stash: 'git stash (can lose work)',
  'pr-merge': 'Merging a pull request (gh pr merge)',
};

const SOURCE_TEXT: Record<GuardSource, string> = { default: "Deir's default", project: 'Set by the team', local: 'This computer only' };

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
          (['default', 'project', 'local'] as const).map((source) => {
            const branches = guard.protected_branches.filter((b) => guard.branch_sources[b] === source);
            return branches.length ? (
              <span key={source} className="flex min-w-0 flex-wrap items-center gap-2">
                {branches.map((b) => (
                  <Badge key={b} tone="action" translate="no">
                    {b}
                  </Badge>
                ))}
                <span className="text-xs text-muted">{t(SOURCE_TEXT[source])}</span>
              </span>
            ) : null;
          })
        ) : (
          <span className="text-[13px] text-muted">{t('None')}</span>
        )}
      </div>
      <p className="m-0 text-xs text-muted">{t('Agents may not merge, commit or push to a protected branch; it changes only through a pull request.')}</p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {guard.rules.map((r) => (
          <li key={r.id} className="flex items-start gap-3">
            <Badge tone={r.on ? 'danger' : 'neutral'} className="mt-px w-[96px] shrink-0 justify-center">
              {r.on ? t('Not allowed') : t('Allowed')}
            </Badge>
            <span className="flex min-w-0 flex-col">
              <span className="font-semibold">{RULE_TEXT[r.id] ? t(RULE_TEXT[r.id]) : r.label}</span>
              {guard.error ? null : <span className="text-xs text-muted">{t(SOURCE_TEXT[r.source])}</span>}
            </span>
          </li>
        ))}
        {guard.extra.map((e) => (
          <li key={`${e.source}:${e.pattern}`} className="flex items-start gap-3">
            <Badge tone="danger" className="mt-px w-[96px] shrink-0 justify-center">
              {t('Not allowed')}
            </Badge>
            <span className="flex min-w-0 flex-col">
              <span className="font-semibold">{e.why}</span>
              <code dir="ltr" className="self-start text-xs break-all text-muted" translate="no">
                {e.pattern}
              </code>
              <span className="text-xs text-muted">{t(SOURCE_TEXT[e.source])}</span>
            </span>
          </li>
        ))}
      </ul>
      {guard.ignored.length ? <p className="m-0 text-xs text-muted">{t('The settings of this computer allow a rule that is on. That has no effect: they can only make the rules stricter.')}</p> : null}
      <p className="m-0 text-xs text-muted">{t("Deir's own rules (secrets, approvals, hook settings, skill installs) always apply. To change these for the team, run deir guard set in your own terminal. To add stricter rules on this computer only, use deir guard set --local.")}</p>
    </Card>
  );
}
