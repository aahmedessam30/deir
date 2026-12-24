// On the project's Settings tab: the clone (remote, branches, last commit), and the repo's own flows next to
// Deir's lanes with the human's choice.
import { Check, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { workApi, type FlowComparison, type FlowMode, type ProjectOverview } from '../work/api';
import { cn } from '../../lib/cn';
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

/** Both first: it is in use until the human chooses, and the usual recommendation for a repo with real rules. */
const MODES: { mode: FlowMode; label: string; hint: string }[] = [
  { mode: 'merge', label: 'Both together', hint: "Deir's steps and approvals, each step done with this repo's own tools, commands and branch rules." },
  { mode: 'repo', label: "This repo's flow only", hint: "The agents run the repo's flow from start to end. Deir only records it: the steps, its approvals as gates, the cost." },
  { mode: 'deir', label: "Deir's lane only", hint: "The agents follow Deir's lane and skip the repo's flow. The repo's other skills still apply." },
];

function modeLabel(mode: string): string {
  const m = MODES.find((x) => x.mode === mode);
  return m ? t(m.label) : mode;
}

/**
 * The flows choice. One radio group of cards per flow (a native radio group: Tab lands on it, the arrow keys
 * move the choice), a check on the chosen card. Choosing only marks the change: Save writes it, because
 * saving renders the agents' files again; Cancel goes back to what is saved.
 */
export function FlowsCard({ data, org, project, reload }: { data: ProjectOverview; org: string | null; project: string; reload: () => void }) {
  const flows = data.repo_skills?.flows ?? [];
  const { phone } = useAuth();
  if (!flows.length) return null;
  const canChoose = data.can.manage && !phone;
  return (
    <Card>
      <CardHeader title={t('Flows')} note={t('This repo has its own flows. The agents follow one per kind of work, never two: you choose.')} />
      {data.can.manage ? <PhoneNote>{t('Choose the flows from the computer.')}</PhoneNote> : null}
      {flows.map((f) => (
        <FlowSection key={f.flow} f={f} canChoose={canChoose} org={org} project={project} reload={reload} />
      ))}
    </Card>
  );
}

function FlowSection({ f, canChoose, org, project, reload }: { f: FlowComparison; canChoose: boolean; org: string | null; project: string; reload: () => void }) {
  const [pending, setPending] = useState<FlowMode | null>(null);
  const [busy, setBusy] = useState(false);
  // Open while nothing is chosen yet, so the comparison is read before the first choice.
  const [compareOpen, setCompareOpen] = useState(!f.decided);
  const saved = f.decided ? f.mode : null;
  const changed = pending !== null && pending !== saved;
  const checked = changed ? pending : saved;
  const legend = f.flow === 'feature' ? t('Choose the feature flow') : t('Choose the issue flow');
  async function save() {
    if (!pending) return;
    setBusy(true);
    try {
      await workApi.setFlow(org, project, f.flow, pending);
      const label = modeLabel(pending);
      toast({
        kind: 'success',
        text:
          f.flow === 'feature'
            ? t('The agents now follow one feature flow: {mode}. Their files were rendered again.', { mode: label })
            : t('The agents now follow one issue flow: {mode}. Their files were rendered again.', { mode: label }),
      });
      setPending(null);
      reload();
    } catch (e) {
      toast({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 font-sans text-[15px] font-semibold">{f.flow === 'feature' ? t('Feature flow') : t('Issue flow (fix lane)')}</h3>
        <span dir="ltr" className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{f.repo.join(', ')}</span>
        {f.decided ? null : <Badge tone="waiting">{t('Not chosen yet')}</Badge>}
      </div>
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">{legend}</legend>
        <div className="grid gap-2 md:grid-cols-3">
          {MODES.map((o) => {
            const on = checked === o.mode;
            const disabled = !canChoose || busy;
            return (
              <label
                key={o.mode}
                className={cn(
                  'relative flex min-w-0 flex-col gap-1.5 rounded-btn border p-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-lapis',
                  on ? 'border-lapis bg-lapis-bg shadow-[inset_0_0_0_1px_var(--lapis)]' : 'border-line bg-surface',
                  disabled ? 'cursor-default' : !on && 'cursor-pointer hover:border-line-strong',
                )}
              >
                <input type="radio" name={`flow-${f.flow}`} value={o.mode} checked={on} disabled={disabled} onChange={() => setPending(o.mode)} className="sr-only" />
                <span className="flex items-start gap-2.5">
                  <span
                    aria-hidden="true"
                    className={cn('mt-px flex size-[18px] flex-none items-center justify-center rounded-full border', on ? 'border-lapis bg-lapis text-on-lapis' : 'border-line-strong bg-surface')}
                  >
                    {on ? <Check size={12} strokeWidth={3} /> : null}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={cn('text-sm font-semibold', on ? 'text-lapis-ink' : 'text-ink')}>{t(o.label)}</span>
                    {o.mode === f.recommended ? (
                      <Badge tone="done" className="h-5 text-[11px]">
                        {t('Recommended')}
                      </Badge>
                    ) : null}
                  </span>
                </span>
                <span className="ps-[28px] text-xs leading-[18px] text-muted">{t(o.hint)}</span>
                {!f.decided && f.mode === o.mode ? <span className="ps-[28px] text-xs font-semibold text-gold-ink">{t('In use until you choose')}</span> : null}
                {changed && saved === o.mode ? <span className="ps-[28px] text-xs font-semibold text-muted">{t('In use until you save')}</span> : null}
              </label>
            );
          })}
        </div>
      </fieldset>
      {changed ? (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-btn bg-gold-bg px-3 py-2.5 text-[13px] text-gold-ink">
          <span className="min-w-0 flex-[1_1_240px]">
            <b className="font-semibold">{t('Not saved yet: {mode}.', { mode: modeLabel(pending) })}</b> {t("Saving renders the agents' files again.")}
          </span>
          <span className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void save()}>
              {busy ? t('Saving…') : t('Save')}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPending(null)}>
              {t('Cancel')}
            </Button>
          </span>
        </div>
      ) : null}
      <details open={compareOpen} onToggle={(e) => setCompareOpen(e.currentTarget.open)} className="text-[13px]">
        <summary className="cursor-pointer select-none font-semibold text-ink-2">{t('Compare the two flows')}</summary>
        <div className="mt-2.5 flex flex-col gap-2.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t('This repo')}</div>
              <ul className="m-0 flex list-disc flex-col gap-0.5 ps-4">
                {f.repo_strengths.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
            <div className="min-w-0">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t("Deir's lane")}</div>
              <ul className="m-0 flex list-disc flex-col gap-0.5 ps-4">
                {f.deir_strengths.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          </div>
          <p className="m-0 text-muted">{f.reason}</p>
        </div>
      </details>
    </section>
  );
}
