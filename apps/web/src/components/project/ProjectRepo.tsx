// On the project page: the clone (remote, branches, last commit), the repo's own flows next to Deir's
// lanes with the human's choice, and who works here (departments switched on or off for this project).
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { workApi, type FlowMode, type ProjectOverview } from '../work/api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardHeader } from '../ui/card';
import { toast } from '../../lib/toast';
import { useAuth } from '../../auth/AuthProvider';
import { PhoneNote } from '../PhoneNote';
import { errorMessage } from '../../lib/api';
import { relativeTime } from '../../lib/format';
import { t, tp } from '../../lib/i18n';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3 border-t border-line py-2 text-[13px] first:border-t-0">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

export function RepoCard({ data }: { data: ProjectOverview }) {
  const r = data.repo;
  if (!r) return null;
  const sync =
    r.upstream === null
      ? t('no upstream branch')
      : r.ahead === 0 && r.behind === 0
        ? t('up to date with {upstream}', { upstream: r.upstream })
        : r.ahead && r.behind
          ? t('{ahead} ahead and {behind} behind {upstream} (as of the last fetch)', { ahead: r.ahead, behind: r.behind, upstream: r.upstream })
          : r.ahead
            ? t('{n} ahead of {upstream} (as of the last fetch)', { n: r.ahead, upstream: r.upstream })
            : t('{n} behind {upstream} (as of the last fetch)', { n: r.behind ?? 0, upstream: r.upstream });
  return (
    <Card>
      <CardHeader title={t('Repository')} note={t('This clone, read with git (nothing is fetched)')} />
      <div>
        <Row label={t('Remote')}>
          {r.web_url ? (
            <a href={r.web_url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-mono no-underline">
              {r.web_url.replace(/^https:\/\//, '')}
              <ExternalLink size={12} aria-hidden="true" className="rtl:-scale-x-100" />
            </a>
          ) : (
            <span className="font-mono">{r.remote ?? t('none')}</span>
          )}
        </Row>
        <Row label={t('Branch')}>
          <span className="font-mono">{r.current_branch ?? t('detached')}</span>
          {r.default_branch ? <span className="text-muted"> · {t('default {branch}', { branch: r.default_branch })}</span> : null}
        </Row>
        <Row label={t('Sync')}>{sync}</Row>
        <Row label={t('Last commit')}>
          {r.last_commit ? (
            <>
              <span className="font-mono">{r.last_commit.sha}</span> {r.last_commit.subject}
              <span className="text-muted">
                {' '}
                · {r.last_commit.author}, {relativeTime(r.last_commit.date)}
              </span>
            </>
          ) : (
            t('none')
          )}
        </Row>
        <Row label={t('Changes')}>{r.changed_files ? tp(r.changed_files, '{n} changed or new file', '{n} changed or new files') : t('clean')}</Row>
        <Row label={t('Local path')}>
          <span className="font-mono text-xs">{r.path}</span>
        </Row>
      </div>
    </Card>
  );
}

const MODES: { mode: FlowMode; label: string; hint: string }[] = [
  { mode: 'merge', label: 'Merge', hint: "Deir's steps and approvals, done with this repo's tools and rules" },
  { mode: 'repo', label: "This repo's", hint: 'the repo flow as it is; Deir records it' },
  { mode: 'deir', label: "Deir's", hint: "Deir's lane only" },
];

function modeLabel(mode: string): string {
  const m = MODES.find((x) => x.mode === mode);
  return m ? t(m.label) : mode;
}

export function FlowsCard({ data, org, project, reload }: { data: ProjectOverview; org: string | null; project: string; reload: () => void }) {
  const flows = data.repo_skills?.flows ?? [];
  const { phone } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  if (!flows.length) return null;
  async function choose(flow: 'feature' | 'fix', mode: FlowMode) {
    setBusy(`${flow}:${mode}`);
    try {
      await workApi.setFlow(org, project, flow, mode);
      const label = modeLabel(mode);
      toast({
        kind: 'success',
        text:
          flow === 'feature'
            ? t('The agents now follow one feature flow: {mode}. Their files were rendered again.', { mode: label })
            : t('The agents now follow one issue flow: {mode}. Their files were rendered again.', { mode: label }),
      });
      reload();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Card>
      <CardHeader title={t('Flows')} note={t('This repo has its own flows. The agents follow one per kind of work, never two: you choose.')} />
      {data.can.manage ? <PhoneNote>{t('Choose the flows from the computer.')}</PhoneNote> : null}
      {flows.map((f) => (
        <section key={f.flow} className="flex flex-col gap-2.5 border-t border-line pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{f.flow === 'feature' ? t('Feature flow') : t('Issue flow (fix lane)')}</span>
            <span className="font-mono text-xs text-muted">{f.repo.join(', ')}</span>
            <Badge tone={f.decided ? 'done' : 'waiting'}>{f.decided ? t('chosen: {mode}', { mode: modeLabel(f.mode) }) : t('default: {mode}, not chosen yet', { mode: modeLabel(f.mode) })}</Badge>
            <span className="text-xs text-muted">{t('recommended: {mode}', { mode: modeLabel(f.recommended) })}</span>
          </div>
          <div className="grid gap-3 text-[13px] sm:grid-cols-2">
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t('This repo')}</div>
              <ul className="m-0 flex list-disc flex-col gap-0.5 ps-4">
                {f.repo_strengths.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t("Deir's lane")}</div>
              <ul className="m-0 flex list-disc flex-col gap-0.5 ps-4">
                {f.deir_strengths.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          </div>
          <p className="m-0 text-[13px] text-muted">{f.reason}</p>
          {data.can.manage && !phone ? (
            <div className="flex flex-wrap gap-2" role="group" aria-label={f.flow === 'feature' ? t('Choose the feature flow') : t('Choose the issue flow')}>
              {MODES.map((m) => (
                <Button
                  key={m.mode}
                  size="sm"
                  variant={f.decided && f.mode === m.mode ? 'primary' : 'secondary'}
                  title={t(m.hint)}
                  aria-pressed={f.decided && f.mode === m.mode}
                  disabled={busy !== null}
                  onClick={() => void choose(f.flow, m.mode)}
                >
                  {t(m.label)}
                  {m.mode === f.recommended ? ` (${t('recommended')})` : ''}
                </Button>
              ))}
            </div>
          ) : null}
        </section>
      ))}
    </Card>
  );
}
