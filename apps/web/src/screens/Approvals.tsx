// Approvals (mockups: Approvals.dc.html, ApprovalsEmpty.dc.html). Every decision waiting on a person, in
// the projects you can read: gates, skill swaps, budget raises, stacks and releases. Approve or send back
// here, or answer Horus in chat (a hook records it the same way). Past approvals show where they were
// decided, or that Deir withdrew them. Refreshes when live events arrive.
import { ScrollBox, ShowMore, useStepped } from '../components/ui/scroll';
import { CheckCircle2, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { workApi, type ApprovalRow } from '../components/work/api';
import { approvalKindLabel, EmptyState, ErrorState, LoadingState, requesterLabel, usdShort, useLiveReload, whereLabel } from '../components/work/ui';
import { PageHeader } from '../components/PageHeader';
import { Notices } from '../components/notices/Notices';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { useApi } from '../hooks/useApi';
import { cn } from '../lib/cn';
import { dateTime, relativeTime } from '../lib/format';
import { t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { rich } from '../lib/rich';
import { asText } from '../lib/labels';

type Filter = 'all' | 'gates' | 'skills' | 'budget' | 'other';
const FILTERS: { value: Filter; label: string; match: (a: ApprovalRow) => boolean }[] = [
  { value: 'all', label: 'All', match: () => true },
  { value: 'gates', label: 'Gates', match: (a) => a.kind === 'G1' || a.kind === 'G2' || a.kind === 'GD' },
  { value: 'skills', label: 'Skills', match: (a) => a.kind === 'skill' },
  { value: 'budget', label: 'Budget', match: (a) => a.kind === 'budget' },
  { value: 'other', label: 'Stack and releases', match: (a) => !['G1', 'G2', 'GD', 'skill', 'budget'].includes(a.kind) },
];

function sourceLabel(source: string | null | undefined): string {
  if (!source) return '';
  return source === 'chat' ? t('in chat') : source === 'dashboard' ? t('on the dashboard') : source === 'server' ? t('on the server') : t('in a terminal');
}

function waitingLine(pending: number, decidable: number): string {
  const waiting =
    decidable < pending
      ? tp(pending, '{n} decision is waiting ({d} you can decide).', '{n} decisions are waiting ({d} you can decide).', { d: decidable })
      : tp(pending, '{n} decision is waiting on you.', '{n} decisions are waiting on you.');
  return `${waiting} ${t('Nothing moves past a gate until you say so.')}`;
}

export default function Approvals() {
  const { data, error, loading, reload } = useApi(() => workApi.approvals(), []);
  useLiveReload(reload, (e) => e.type.startsWith('approval.') || e.type === 'capability.swapped' || e.type.startsWith('release.') || e.type.startsWith('stack.'));
  const [filter, setFilter] = useState<Filter>('all');
  const [history, setHistory] = useState(false);

  const all = data ?? [];
  const pending = all.filter((a) => a.status === 'pending').sort((a, b) => b.requested_at.localeCompare(a.requested_at));
  const decided = all.filter((a) => a.status !== 'pending').sort((a, b) => (b.decided_at ?? '').localeCompare(a.decided_at ?? ''));
  const decidable = pending.filter((a) => a.canDecide).length;
  const shown = pending.filter(FILTERS.find((f) => f.value === filter)?.match ?? (() => true));
  const pendingStep = useStepped(shown, 20, filter);
  const past = useStepped(decided);
  const visibleFilters = FILTERS.filter((f) => f.value !== 'other' || pending.some(f.match));

  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Workspace') }, { label: t('Approvals') }]}
        title={t('Approvals')}
        description={
          data
            ? pending.length
              ? waitingLine(pending.length, decidable)
              : t('Decisions that wait on you appear here.')
            : t('Gates, skill swaps and budget raises that wait on a person.')
        }
      />
      {pending.length ? (
        <div className="flex items-start gap-3 rounded-card border border-line bg-subtle px-4 py-3 text-[13px] text-ink-2">
          <MessageSquare size={18} aria-hidden="true" className="mt-px flex-none text-lapis" />
          <p className="m-0">
            {rich(t('Or reply {word} to Horus in your Claude Code session, also from your phone. Horus records the same decision here, with who approved it and where.'), {
              word: <b className="font-semibold text-ink">approve</b>,
            })}
          </p>
        </div>
      ) : null}

      <Notices />

      <div role="group" aria-label={t('Filter approvals')} className="flex flex-wrap gap-2">
        {visibleFilters.map((f) => {
          const count = pending.filter(f.match).length;
          return (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cn(
                'inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full border px-3.5 text-[13px] font-semibold',
                filter === f.value ? 'border-ink bg-ink text-bg' : 'border-line-strong bg-surface text-ink-2 hover:bg-band',
              )}
            >
              {t(f.label)}
              <span className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs', count ? 'bg-gold text-on-gold' : filter === f.value ? 'bg-bg/20' : 'bg-band text-muted')}>{count}</span>
            </button>
          );
        })}
      </div>

      {error && !data ? <ErrorState message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingState label={t('Loading approvals')} /> : null}
      {error && data ? <ErrorState message={error} onRetry={reload} /> : null}

      {data && !shown.length ? (
        <Card>
          <EmptyState
            icon={<CheckCircle2 size={30} />}
            title={pending.length ? t('Nothing of this kind waits') : t('Nothing waits for you')}
            action={
              <>
                {decided.length ? (
                  <Button variant="link" onClick={() => setHistory(true)}>
                    {t('See past approvals')}
                  </Button>
                ) : null}
                <ButtonLink to={paths.home()} size="sm">
                  {t('Back to home')}
                </ButtonLink>
              </>
            }
          >
            {t('Every gate is cleared. When an agent needs a decision, it lands here and Horus tells you in your Claude Code session.')}
          </EmptyState>
        </Card>
      ) : null}

      {shown.length ? (
        <ScrollBox size="feed" label={t('Approvals, scrolls')} className="-mx-1 px-1 py-1">
          <div className="flex flex-col gap-4">
            {pendingStep.shown.map((a) => (
              <ApprovalCard key={a.id} a={a} onDone={reload} />
            ))}
            <ShowMore rest={pendingStep.rest} more={pendingStep.more} />
          </div>
        </ScrollBox>
      ) : null}

      {data && decided.length ? (
        <section className="flex flex-col gap-3">
          <button type="button" aria-expanded={history} onClick={() => setHistory((h) => !h)} className="cursor-pointer self-start border-0 bg-transparent p-0 font-display text-xl text-ink">
            {t('Past approvals')} <span className="font-sans text-[13px] text-muted">({decided.length}) {history ? t('Hide') : t('Show')}</span>
          </button>
          {history ? (
            <Card className="p-0">
              <ScrollBox size="table" table label={t('Past approvals, scrolls')}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('Outcome')}</th>
                      <th scope="col">{t('What')}</th>
                      <th scope="col">{t('Where')}</th>
                      <th scope="col">{t('Closed|approval')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {past.shown.map((a) => (
                      <tr key={a.id}>
                        <td>
                          {a.status === 'withdrawn' ? <Badge>{t('Withdrawn|approval')}</Badge> : <Badge tone={a.status === 'approved' ? 'done' : 'danger'}>{a.status === 'approved' ? t('Approved') : t('Sent back')}</Badge>}
                        </td>
                        <th scope="row">
                          <span className="flex flex-col gap-0.5">
                            <span className="font-semibold">{a.title}</span>
                            <span className="text-xs text-muted">
                              {approvalKindLabel(a)} · <code className="text-xs">{a.id}</code>
                              {a.note ? ` · “${a.note}”` : ''}
                            </span>
                          </span>
                        </th>
                        <td className="text-[13px] text-muted">{whereLabel(a.org_name ?? a.company, a.project)}</td>
                        <td className="text-[13px] text-muted">
                          {a.decided_at ? <time dateTime={a.decided_at} title={dateTime(a.decided_at)}>{relativeTime(a.decided_at)}</time> : null}
                          {a.status === 'withdrawn' ? ` · ${t('the item started again')}` : a.source ? ` · ${sourceLabel(a.source)}` : ''}
                        </td>
                      </tr>
                    ))}
                    <ShowMore as="tr" rest={past.rest} more={past.more} />
                  </tbody>
                </table>
              </ScrollBox>
            </Card>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

function skillNames(v: unknown): string {
  if (!v || typeof v !== 'object') return '';
  const r = v as Record<string, unknown>;
  if (Array.isArray(r.skills)) return r.skills.map((s) => asText((s as Record<string, unknown>).skill)).filter(Boolean).join(' + ');
  const ref = asText(r.ref);
  return `${asText(r.skill)}${ref && ref !== 'to-pin' ? ` @ ${ref}` : ''}`;
}

/** What the approval's recorded data says, as a few lines. */
function evidence(a: ApprovalRow): string[] {
  const d = a.data ?? {};
  const out: string[] = [];
  if (a.kind === 'skill') {
    if (asText(d.capability)) {
      out.push(
        asText(d.scope) && asText(d.scope) !== 'pin'
          ? t('Capability {capability} for stack {scope}', { capability: asText(d.capability), scope: asText(d.scope) })
          : t('Capability {capability} for this project', { capability: asText(d.capability) }),
      );
    }
    if (d.previous) out.push(t('Now: {skills}', { skills: skillNames(d.previous) }));
    if (d.next) out.push(t('Proposed: {skills}', { skills: skillNames(d.next) }));
    if (Array.isArray(d.changed) && d.changed.length) out.push(t('Needs review: {skills} (pinned ref, content hash and scan in Skills)', { skills: d.changed.map(asText).join(', ') }));
  } else if (a.kind === 'budget') {
    const day = asText(d.period) === 'day';
    const item = asText(d.scope) === 'feature';
    if (item) out.push(t('Raises the limit of this item'));
    else if (asText(d.scope)) {
      const vars = { scope: `${asText(d.scope)}${asText(d.agent) ? ` (${asText(d.agent)})` : ''}`, key: asText(d.key) };
      out.push(day ? t('Raises the daily cap of the {scope} for {key}', vars) : t('Raises the monthly cap of the {scope} for {key}', vars));
    }
    if (typeof d.add_usd === 'number') {
      const amount = usdShort(d.add_usd);
      out.push(item ? t('Adds {amount} to what the item may cost', { amount }) : day ? t('Adds {amount} for that day only', { amount }) : t('Adds {amount} for that month only', { amount }));
    }
  } else if (a.kind === 'stack') {
    out.push(t('Approving sets the project stack the architect proposed; builders wait for it.'));
  } else if (a.kind === 'release') {
    out.push(t('Ships release {version} once every item passed its Definition of Done.', { version: a.ref ?? '' }));
  } else if (a.kind === 'G1' || a.kind === 'G2') {
    out.push(a.kind === 'G1' ? t('Approve the spec before design and planning go on.') : t('Approve the plan before the builders start.'));
  } else if (a.kind === 'GD') {
    out.push(t('Approve the design and its mockups (in the feature folder, design/) before the UI is built.'));
  }
  return out;
}

function ApprovalCard({ a, onDone }: { a: ApprovalRow; onDone: () => void }) {
  const lines = evidence(a);
  const isSkill = a.kind === 'skill';
  const isBudget = a.kind === 'budget';
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-5 shadow-card">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <Badge tone="waiting">{approvalKindLabel(a)}</Badge>
        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
          <h2 className="m-0 font-sans text-base font-semibold leading-6">{a.title}</h2>
          <span className="text-[13px] text-muted">
            {whereLabel(a.org_name, a.project)}
            {a.feature_title ? ` · ${a.feature_title}` : ''} · {requesterLabel(a.requested_by)} · <time dateTime={a.requested_at}>{relativeTime(a.requested_at)}</time> · <code className="text-xs">{a.id}</code>
          </span>
        </div>
      </div>
      {lines.length ? (
        <div className="flex flex-col gap-1 rounded-btn border border-line bg-subtle px-4 py-3">
          <span className="text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('Evidence')}</span>
          <ul className="m-0 flex list-disc flex-col gap-1 ps-5 text-[13px] text-ink-2">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <ApprovalActions approval={a} canDecide={a.canDecide} onDone={onDone} approveLabel={isSkill ? t('Approve swap') : isBudget ? t('Approve raise') : t('Approve')} />
        <span className="ms-auto flex flex-wrap gap-4 text-[13px]">
          {a.feature ? (
            <Link to={paths.feature(a.company, a.project, a.feature)} className="font-semibold no-underline">
              {t('Open the feature')}
            </Link>
          ) : null}
          {isSkill ? (
            <Link to={`${paths.skills()}?project=${encodeURIComponent(`${a.company ?? ''}/${a.project}`)}`} className="font-semibold no-underline">
              {t('Compare in Skills')}
            </Link>
          ) : null}
          {isBudget ? (
            <Link to={paths.budget()} className="font-semibold no-underline">
              {t('Open budget')}
            </Link>
          ) : null}
          {!a.feature && !isSkill && !isBudget ? (
            <Link to={paths.project(a.company, a.project)} className="font-semibold no-underline">
              {t('Open the project')}
            </Link>
          ) : null}
        </span>
      </div>
    </article>
  );
}
