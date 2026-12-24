// One project, of an organization (/orgs/:org/projects/:project) or standalone (/projects/:project), in
// three tabs, each its own URL (components/project/project-tabs.ts):
//   Overview  the project's own address: what waits on you, the features board with the releases, the
//             budget and the activity. What you look at every day.
//   Team      .../team: the staffing and the skills.
//   Settings  .../settings: the stack, the lanes it allows (Horus picks one per request and you can
//             override it), the flows, the repository, the guard rules and the server sync.
// Refreshes when the project's events arrive.
import { FadeScroll } from '../components/ui/scroll';
import { cn } from '../lib/cn';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { workApi, type FeatureRow, type ProjectOverview } from '../components/work/api';
import { ServerCopyNote } from '../components/work/ServerCopyNote';
import { BudgetDialog } from '../components/work/BudgetEditor';
import { FlowsCard, RepoCard } from '../components/project/ProjectRepo';
import { StaffingCard } from '../components/project/Staffing';
import { SkillsCard } from '../components/project/SkillsCard';
import { GuardCard } from '../components/project/GuardCard';
import { SyncCard } from '../components/project/SyncCard';
import { ProjectTabBar } from '../components/project/ProjectTabBar';
import { projectTabOf } from '../components/project/project-tabs';
import { DONE_SHOWN, doneColumn } from '../components/project/done-column';
import { ActivityList } from '../components/work/ActivityList';
import {
  AgentAvatar, approvalKindLabel, budgetLabel, EmptyState, ErrorState, laneLabel, LoadingState, Meter, requesterLabel, stageLabel, usd, usdShort, useLiveReload,
} from '../components/work/ui';
import { PageHeader, type Crumb } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button, ButtonLink } from '../components/ui/button';
import { Card, CardHeader, CardRow } from '../components/ui/card';
import { useApi } from '../hooks/useApi';
import { relativeTime } from '../lib/format';
import { formatNumber, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';
import { useAuth } from '../auth/AuthProvider';
import { PhoneNote } from '../components/PhoneNote';
import { rich } from '../lib/rich';

const STATUS_LABELS: Record<string, string> = { ready: 'Ready', working: 'Working', blocked: 'Blocked', done: 'Done' };

const LAYER_LABELS: Record<string, string> = {
  runtime: 'Runtime',
  frontend: 'Frontend',
  backend: 'Backend',
  mobile: 'Mobile',
  desktop: 'Desktop',
  database: 'Database',
  services: 'Services',
  qa: 'Tests',
  devops: 'CI and infra',
  ai: 'AI / ML',
  cms: 'CMS',
  game: 'Game',
};

const LANE_TEXT: Record<string, string> = {
  full: 'Brief, spec, plan, build, review, QA, security, your merge',
  fix: 'Reproduce, fix, review, QA, your merge',
  docs: 'Write, review, your merge',
  design: 'Design, critique, your approval',
  release: 'Changelog, tag, launch notes',
};

/** Board columns and the lane steps that land in each. */
const COLUMNS: { id: string; label: string; stages: string[] }[] = [
  { id: 'brief', label: 'Brief', stages: ['brief', 'research', 'collect', 'prepare'] },
  { id: 'spec', label: 'Spec', stages: ['spec'] },
  { id: 'design', label: 'Design', stages: ['design', 'design-review'] },
  { id: 'plan', label: 'Plan', stages: ['plan', 'reproduce-plan'] },
  { id: 'build', label: 'Build', stages: ['build', 'docs'] },
  { id: 'review', label: 'Review', stages: ['review'] },
  { id: 'qa', label: 'QA', stages: ['qa'] },
  { id: 'security', label: 'Security', stages: ['security', 'dod'] },
  { id: 'merge', label: 'Your merge', stages: ['merge', 'ship', 'publish', 'marketing'] },
  { id: 'done', label: 'Done', stages: [] },
];

/** Board columns: wide enough for a title on two lines; on a phone most of the screen, the next one peeking. */
const BOARD_COLUMN = 'minmax(min(232px, 78vw), 1fr)';
const RELEASE_COLUMN = 'minmax(min(280px, 78vw), 320px)';

/**
 * Lists on this page scroll inside their card from the small-screen breakpoint up, with a most height (so a
 * short list leaves no empty space). On a phone the lists run in the page: a box scrolling up and down inside
 * a page that scrolls too catches the thumb. The board is the exception: it swipes sideways a column at a
 * time, and without a height every short column would leave a gap as tall as the longest one, so there it
 * keeps most of the screen's height, with its stage headers in view.
 */
const INNER_SCROLL = {
  list: 'sm:max-h-[420px] sm:overflow-y-auto',
  board: 'max-h-[min(560px,70svh)] snap-x snap-mandatory overflow-auto sm:snap-none',
  releases: 'snap-x snap-mandatory overflow-x-auto sm:snap-none sm:max-h-[360px]',
};

/** On a phone, "Waits on you here" shows this many approvals before "Show all". */
const PHONE_APPROVALS = 5;

/** The quiet full-width button under a list that shows the rest of it, or hides it again. */
function ListToggle({ expanded, total, onToggle, className }: { expanded: boolean; total: number; onToggle: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className={cn('w-full cursor-pointer rounded-btn border-0 bg-transparent py-2 text-[13px] font-semibold text-lapis hover:bg-active', className)}
    >
      {expanded ? t('Show fewer') : t('Show all {n}', { n: formatNumber(total) })}
    </button>
  );
}

function columnOf(f: FeatureRow): string {
  if (f.state === 'done') return 'done';
  return COLUMNS.find((c) => c.stages.includes(f.stage))?.id ?? 'brief';
}

export default function Project() {
  const params = useParams();
  const org = params.org ?? null;
  const project = params.project ?? '';
  const tab = projectTabOf(params.tab);
  const { data, error, loading, reload } = useApi(() => workApi.projectOverview(org, project), [org, project]);
  const activity = useApi(() => workApi.activity({ org, project, limit: 12 }), [org, project]);
  useLiveReload(
    () => {
      reload();
      activity.reload();
    },
    (e) => e.project === project && (e.company ?? null) === org,
  );
  const [editing, setEditing] = useState(false);

  const crumbs: Crumb[] = org
    ? [{ label: t('Organizations'), to: paths.home() }, { label: data?.project.org_name ?? org, to: paths.org(org) }, { label: project }]
    : [{ label: t('Standalone projects'), to: paths.home() }, { label: project }];
  const initCommand = <code>deir init{org ? ` --company ${org}` : ''} --project {project}</code>;
  const p = data?.project;
  return (
    <>
      <PageHeader
        crumbs={crumbs}
        title={<span className="font-mono text-[28px] [overflow-wrap:anywhere]">{project}</span>}
        description={
          p ? (
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
              {p.url ? (
                <a href={p.url} target="_blank" rel="noreferrer noopener" className="inline-flex min-w-0 items-center gap-1 font-mono text-[13px] no-underline [overflow-wrap:anywhere]">
                  {p.url.replace(/^https?:\/\//, '')}
                  <ExternalLink size={12} aria-hidden="true" className="flex-none rtl:-scale-x-100" />
                </a>
              ) : null}
              <span>{p.name}</span>
              {!org ? <Badge>{t('Standalone')}</Badge> : null}
            </span>
          ) : (
            t('Features in flight, releases, approvals and capabilities of this project.')
          )
        }
        actions={
          <>
            <ButtonLink to={paths.communications()}>{t('Agent communications')}</ButtonLink>
            <ButtonLink to={`${paths.skills()}?project=${encodeURIComponent(`${org ?? ''}/${project}`)}`}>{t('Skills')}</ButtonLink>
          </>
        }
      />
      {error && !data ? <ErrorState message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingState label={t('Loading the project')} /> : null}
      {data && p ? (
        <>
          <ProjectTabBar data={data} org={org} project={project} active={tab} />
          {p.synced ? <SyncedCard synced={p.synced} /> : null}
          {!p.initialized && !p.synced ? (
            <Card>
              <CardHeader title={p.cloned ? t('Not set up on this machine yet') : t('Not cloned on this machine yet')} />
              <p className="m-0 text-[13px] text-muted">
                {p.cloned
                  ? rich(t('The repo is here but has no {file}. Run {command} in it.'), { file: <code>.deir/project.yaml</code>, command: initCommand })
                  : p.url
                    ? rich(t('Clone the repo ({url}), set its path in your workspace file and import it again, then run {command} in the clone.'), { url: p.url, command: initCommand })
                    : rich(t('Clone the repo, set its path in your workspace file and import it again, then run {command} in the clone.'), { command: initCommand })}{tab === 'overview' ? <> {t('Its budget below already applies.')}</> : null}
              </p>
            </Card>
          ) : null}
          {tab === 'overview' ? (
            <>
              {data.approvals.some((a) => a.status === 'pending' && a.kind !== 'budget') ? <WaitsOnYou data={data} reload={reload} /> : null}
              <Board data={data} org={org} project={project} />
              <CardRow min={380}>
                <BudgetCard data={data} onEdit={() => setEditing(true)} reload={reload} />
                <Card>
                  <CardHeader title={t('Activity')} note={t('Latest events in this project')} />
                  {activity.data?.events.length ? <ActivityList events={activity.data.events} showWhere={false} byDay /> : <p className="m-0 text-[13px] text-muted">{activity.error ?? t('No events yet.')}</p>}
                </Card>
              </CardRow>
            </>
          ) : null}
          {tab === 'team' ? (
            <>
              <StaffingCard data={data} org={org} project={project} reload={reload} />
              {p.initialized ? <SkillsCard org={org} project={project} /> : null}
            </>
          ) : null}
          {tab === 'settings' ? (
            <>
              <CardRow min={380}>
                <StackCard data={data} />
                <LanesCard data={data} />
              </CardRow>
              <FlowsCard data={data} org={org} project={project} reload={reload} />
              {data.repo ? (
                <CardRow min={420}>
                  <RepoCard data={data} />
                  <GuardCard data={data} />
                </CardRow>
              ) : (
                <GuardCard data={data} />
              )}
              <SyncCard key={`${org ?? ''}/${project}`} data={data} org={org} project={project} />
            </>
          ) : null}
          <BudgetDialog
            open={editing}
            onClose={() => setEditing(false)}
            title={t('Budget of {name}', { name: project })}
            current={p.budget}
            note={org ? t('This project only. The organization budget still applies on top.') : t('A standalone project has only this budget.')}
            save={(policy) => workApi.setProjectBudget(org, project, policy)}
            onSaved={reload}
          />
        </>
      ) : null}
    </>
  );
}

/** A synced project on a server: read only here, from what the linked laptops sent. */
function SyncedCard({ synced }: { synced: NonNullable<ProjectOverview['project']['synced']> }) {
  return (
    <Card>
      {synced.server_copy ? <ServerCopyNote /> : null}
      <CardHeader title={t('Synced from linked laptops')} note={synced.last_at ? t('Last change {time}', { time: relativeTime(synced.last_at) }) : undefined} />
      <p className="m-0 text-[13px] text-muted">
        {synced.devices
          ? t('Read only here: sessions, features, events and spend from {laptops} ({people}). Code, prompts and messages stay on the laptops; criteria and plan text too, unless the project shares it.', {
              laptops: tp(synced.devices, '{n} laptop', '{n} laptops'),
              people: synced.people.join(t(', ')),
            })
          : t('No laptop has synced this project yet. Link a laptop with deir link; its sessions, features and events show up here.')}
      </p>
    </Card>
  );
}

function StackCard({ data }: { data: ProjectOverview }) {
  const stack = data.project.core_stack ?? data.project.stack ?? {};
  const rows = data.project.stack_card?.length
    ? data.project.stack_card
    : Object.entries(stack)
        .filter(([, ids]) => ids && ids.length)
        .map(([layer, ids]) => ({ layer, label: layer, items: (ids ?? []).map((id) => ({ id, label: id, version: undefined as string | undefined })) }));
  const layers = rows.filter((r) => r.layer !== 'runtime');
  const count = layers.reduce((n, r) => n + r.items.length, 0);
  return (
    <Card>
      <CardHeader
        title={t('Stack')}
        note={count ? (data.project.initialized ? tp(count, '{n} technology detected from the code', '{n} technologies detected from the code') : tp(count, '{n} technology declared', '{n} technologies declared')) : undefined}
      />
      {data.config?.stack_pending ? <Badge tone="waiting">{t("The architect's stack proposal waits on you")}</Badge> : null}
      {layers.length ? (
        <dl className="m-0 flex flex-col gap-2.5">
          {rows.map((r) => (
            <div key={r.layer} className="flex flex-col gap-1">
              <dt className="text-xs font-semibold uppercase tracking-[0.05em] text-muted">{LAYER_LABELS[r.layer] ? t(LAYER_LABELS[r.layer]!) : r.label}</dt>
              <dd className="m-0 flex flex-wrap gap-1.5">
                {r.items.map((it) => (
                  <span key={it.id} className="inline-flex items-baseline gap-1 rounded-md bg-band px-2 py-0.5 text-[13px] text-ink-2">
                    {it.label}
                    {it.version ? <span dir="ltr" className="font-mono text-[11px] text-muted">{it.version}</span> : null}
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="m-0 text-[13px] text-muted">{t('No stack yet. In a new project the architect proposes one with the first brief, and you approve it in chat.')}</p>
      )}
      <p className="m-0 text-xs text-muted">
        {rich(t('Re-detect from the code with {command} in the repo.'), { command: <code>deir stack detect --merge</code> })}
      </p>
    </Card>
  );
}

function LanesCard({ data }: { data: ProjectOverview }) {
  const allowed = new Set(data.config?.lanes.allowed ?? []);
  const order = Object.keys(LANE_TEXT);
  const rank = (n: string) => (order.includes(n) ? order.indexOf(n) : order.length);
  const lanes = data.lanes.filter((l) => LANE_TEXT[l.name] || allowed.has(l.name)).sort((a, b) => rank(a.name) - rank(b.name));
  if (!data.config) {
    return (
      <Card>
        <CardHeader title={t('Lanes')} />
        <p className="m-0 text-[13px] text-muted">
          {t('Each work item gets its own lane (fix, feature, docs or design). The lanes this project allows are set when it is set up with deir init: by default Full, Fix, Docs, Design and Release.')}
        </p>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader title={t('Lanes allowed in this project')} />
      <p className="m-0 text-[13px] text-muted">
        {t('Horus picks the lane for each request you send in chat: bug fix to Fix, new feature to Full, docs to Docs, design change to Design. Say “make it a fix” to override.')}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {lanes.map((l) => {
          const on = allowed.has(l.name);
          return (
            <li key={l.name} className="flex items-start gap-3">
              <Badge tone={on ? 'done' : 'neutral'} className="mt-px w-[96px] justify-center">
                {on ? t('Allowed') : t('Not allowed')}
              </Badge>
              <span className="flex min-w-0 flex-col">
                <span className={on ? 'font-semibold' : 'font-semibold text-muted'}>{laneLabel(l.name)}</span>
                <span className="text-xs text-muted">{LANE_TEXT[l.name] ? t(LANE_TEXT[l.name]) : l.description}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="m-0 text-xs text-muted">{t("Gates in each lane wait for you. Review runs on a different model from the builders. Allowed lanes live in the project's .deir/project.yaml.")}</p>
    </Card>
  );
}

function BudgetCard({ data, onEdit, reload }: { data: ProjectOverview; onEdit: () => void; reload: () => void }) {
  const p = data.project;
  const { phone } = useAuth();
  const raises = data.approvals.filter((a) => a.kind === 'budget' && a.status === 'pending');
  return (
    <Card>
      <CardHeader
        title={t('Budget')}
        note={budgetLabel(p.budget)}
        action={
          data.can.manage_budget && !phone ? (
            <Button size="sm" onClick={onEdit}>
              {p.budget.mode === 'limited' ? t('Edit limit') : t('Set a limit')}
            </Button>
          ) : undefined
        }
      />
      {data.can.manage_budget ? <PhoneNote>{t('Change budgets from the computer.')}</PhoneNote> : null}
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px]">
          <b className="font-semibold">{usd(p.spent_month_usd)}</b> <span className="text-muted">{p.monthly_limit_usd !== null ? t('of {amount} monthly limit', { amount: usdShort(p.monthly_limit_usd) }) : t('this month · Unlimited')}</span>
        </span>
        {p.monthly_limit_usd !== null ? (
          <>
            <Meter value={p.spent_month_usd} max={p.monthly_limit_usd} label={t('Spend this month')} />
            <span className="text-xs text-muted">
              {t('{percent}% used · hard stop at {amount}', { percent: formatNumber(Math.round((p.spent_month_usd / p.monthly_limit_usd) * 100)), amount: usdShort(p.monthly_limit_usd) })}
            </span>
          </>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px]">
          <b className="font-semibold">{usd(p.spent_today_usd)}</b> <span className="text-muted">{p.daily_limit_usd !== null ? t('of {amount} daily cap', { amount: usdShort(p.daily_limit_usd) }) : t('today · no daily cap')}</span>
        </span>
        {p.daily_limit_usd !== null ? <Meter value={p.spent_today_usd} max={p.daily_limit_usd} label={t('Spend today')} /> : null}
      </div>
      {p.blocked_by_budget ? (
        <Badge tone="danger" dot className="h-auto min-h-6 self-start whitespace-normal py-1 [overflow-wrap:anywhere] [&>span[aria-hidden]]:flex-none">
          {t('Paused: {reason}', { reason: p.blocked_by_budget })}
        </Badge>
      ) : null}
      {raises.map((r) => (
        <div key={r.id} className="flex flex-col gap-2 rounded-btn bg-gold-bg px-3 py-2.5 text-[13px] text-gold-ink">
          <span>{t('Raise requested: {title}', { title: r.title })}</span>
          <ApprovalActions approval={r} canDecide={r.canDecide} onDone={reload} approveLabel={t('Approve raise')} rejectLabel={t('Reject')} />
        </div>
      ))}
      {data.org_budget ? (
        <p className="m-0 text-xs text-muted">{t('Organization budget on top: {budget}.', { budget: budgetLabel(data.org_budget.budget) })}</p>
      ) : (
        <p className="m-0 text-xs text-muted">{t('Standalone: no organization budget applies.')}</p>
      )}
    </Card>
  );
}

function WaitsOnYou({ data, reload }: { data: ProjectOverview; reload: () => void }) {
  const pending = data.approvals.filter((a) => a.status === 'pending' && a.kind !== 'budget');
  // Phone only: the first few, then "Show all". From the small-screen breakpoint up the card scrolls instead.
  const [allOnPhone, setAllOnPhone] = useState(false);
  if (!pending.length) return null;
  const title = (slug?: string) => (slug ? data.features.find((f) => f.slug === slug)?.title ?? slug : null);
  return (
    <Card>
      <CardHeader title={t('Waits on you here')} note={tp(pending.length, '{n} decision', '{n} decisions')} />
      <FadeScroll label={t('Waits on you here, scrolls')} className={INNER_SCROLL.list} bleed>
      <ul className="m-0 list-none p-0">
        {pending.map((a, i) => (
          <li key={a.id} className={cn('flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line py-3', !allOnPhone && i >= PHONE_APPROVALS && 'max-sm:hidden')}>
            <span className="w-[112px] flex-none">
              <Badge tone="waiting">{approvalKindLabel(a)}</Badge>
            </span>
            <span className="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
              <span className="font-semibold">{a.title}</span>
              <span className="text-[13px] text-muted">
                {title(a.feature) ? `${title(a.feature)} · ` : ''}
                {requesterLabel(a.requested_by)} · {relativeTime(a.requested_at)}
              </span>
            </span>
            <ApprovalActions approval={a} canDecide={a.canDecide} onDone={reload} />
          </li>
        ))}
      </ul>
      </FadeScroll>
      {pending.length > PHONE_APPROVALS ? <ListToggle expanded={allOnPhone} total={pending.length} onToggle={() => setAllOnPhone((v) => !v)} className="sm:hidden" /> : null}
    </Card>
  );
}

function Board({ data, org, project }: { data: ProjectOverview; org: string | null; project: string }) {
  const features = data.features;
  const inFlight = features.filter((f) => f.state !== 'done').length;
  const columns = COLUMNS.filter((c) => c.id !== 'design' || data.config?.has_ui !== false || features.some((f) => columnOf(f) === 'design'));
  const pendingGate = (f: FeatureRow) => data.approvals.find((a) => a.feature === f.slug && a.status === 'pending' && (a.kind === 'G1' || a.kind === 'G2' || a.kind === 'GD'));
  const name = (role: string) => data.agents.find((a) => a.role === role)?.name ?? role;
  const [allDone, setAllDone] = useState(false);
  return (
    <Card>
      <CardHeader
        title={t('Work')}
        note={features.length ? t('{n} in flight · each item has its own lane', { n: formatNumber(inFlight) }) : undefined}
        action={features.length ? <Link to={paths.work({ org, project })} className="text-[13px] font-semibold no-underline">{t('See all in Work')}</Link> : undefined}
      />
      {features.length ? (
        <FadeScroll label={t('Features board, scrolls')} className={cn('pb-1', INNER_SCROLL.board)}>
          <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${columns.length}, ${BOARD_COLUMN})` }}>
            {columns.map((c) => {
              const all = features.filter((f) => columnOf(f) === c.id);
              // Done keeps the last ones finished in view; the rest wait behind "Show all".
              const done = c.id === 'done' ? doneColumn(all, allDone) : null;
              const items = done ? done.shown : all;
              return (
                <section key={c.id} aria-label={t(c.label)} className="flex min-w-0 snap-start flex-col gap-2 rounded-btn bg-subtle p-2">
                  {/* Stays in view while the board scrolls down. */}
                  <h3 className="sticky top-0 z-[1] -mx-2 -mt-2 mb-0 flex items-center justify-between rounded-t-btn bg-subtle px-3 pb-1 pt-2 font-sans text-xs font-semibold uppercase tracking-[0.05em] text-muted">
                    {t(c.label)} <span className="font-mono">{formatNumber(all.length)}</span>
                  </h3>
                  {items.map((f) => {
                    const gate = pendingGate(f);
                    const holders = Object.entries(f.agents).filter(([, a]) => a.status === 'ready' || a.status === 'working' || a.status === 'blocked');
                    return (
                      <Link key={f.slug} to={paths.feature(org, project, f.slug)} className="flex flex-col gap-1.5 rounded-btn border border-line bg-surface p-2.5 text-ink no-underline shadow-card hover:border-line-strong hover:text-ink">
                        <span className="text-[13px] font-semibold leading-[18px]">{f.title}</span>
                        <span className="flex flex-wrap gap-1">
                          <Badge className="h-5 text-[11px]">
                            {laneLabel(f.lane)}
                          </Badge>
                          {f.release ? <Badge className="h-5 text-[11px]">{f.release}</Badge> : null}
                          {f.spent_usd > 0 ? (
                            <span className="text-[11px] font-semibold leading-5 tabular-nums text-muted" title={t('Cost of this item')}>
                              {usd(f.spent_usd)}
                            </span>
                          ) : null}
                        </span>
                        {gate ? (
                          <Badge tone="waiting" className="h-5 self-start text-[11px]">
                            {t('{gate} waits on you', { gate: gate.kind })}
                          </Badge>
                        ) : f.state === 'blocked' ? (
                          <Badge tone="danger" dot className="h-5 self-start text-[11px]">
                            {t('Blocked')}
                          </Badge>
                        ) : null}
                        {holders.length ? (
                          <span className="flex items-center gap-1.5">
                            {holders.map(([role, a]) => (
                              <span key={role} title={`${name(role)}: ${STATUS_LABELS[a.status] ? t(STATUS_LABELS[a.status] ?? '') : a.status}`}>
                                <AgentAvatar name={name(role)} live={a.status !== 'blocked'} size={22} />
                              </span>
                            ))}
                            <span className="truncate text-[11px] text-muted">{holders.map(([role]) => name(role)).join(t(', '))}</span>
                          </span>
                        ) : null}
                      </Link>
                    );
                  })}
                  {done && all.length > DONE_SHOWN ? <ListToggle expanded={allDone} total={all.length} onToggle={() => setAllDone((v) => !v)} /> : null}
                </section>
              );
            })}
          </div>
        </FadeScroll>
      ) : (
        <EmptyState title={t('No features yet')}>{t('Tell Horus what you need in your Claude Code session. It picks the lane (fix, feature, docs or design) and the work shows up here.')}</EmptyState>
      )}
      {data.unlinked_spend_usd > 0 ? (
        <p className="m-0 text-xs text-muted">{t('{amount} of this project’s spend is not linked to an item: it is from before Deir linked spend to items, or from work outside one.', { amount: usd(data.unlinked_spend_usd) })}</p>
      ) : null}
      <Releases data={data} org={org} project={project} />
    </Card>
  );
}

/** Releases, inside the Features card: one line when there are none, else each release with its items. */
function Releases({ data, org, project }: { data: ProjectOverview; org: string | null; project: string }) {
  const title = (slug: string) => data.features.find((f) => f.slug === slug);
  const releases = [...data.releases].reverse();
  if (!releases.length) {
    return (
      <p className="m-0 border-t border-line pt-3 text-xs text-muted">
        <b className="font-semibold text-ink-2">{t('Releases')}</b> · {t('No releases yet. Horus groups finished items into a release when you ask; shipping one waits for your approval.')}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      <h3 className="m-0 font-sans text-xs font-semibold uppercase tracking-[0.05em] text-muted">{t('Releases')}</h3>
      <FadeScroll label={t('Releases, scrolls')} className={cn('pb-1', INNER_SCROLL.releases)}>
        <ul className="m-0 grid w-max min-w-full list-none grid-flow-col items-start gap-2 p-0" style={{ gridAutoColumns: RELEASE_COLUMN }}>
          {releases.map((r) => (
            <li key={r.version} className="flex min-w-0 snap-start flex-col gap-1.5 rounded-btn bg-subtle p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[13px] font-semibold">{r.version}</span>
                <Badge tone={r.status === 'shipped' ? 'done' : 'live'}>{r.status === 'shipped' ? t('Shipped') : t('In progress')}</Badge>
                <span className="text-xs text-muted">{tp(r.features.length, '{n} item', '{n} items')}</span>
                {r.marketing !== 'none' ? <span className="text-xs text-muted">{t(r.marketing === 'done' ? 'Launch notes: ready' : 'Launch notes: requested')}</span> : null}
              </div>
              {r.features.length ? (
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                  {r.features.map((slug) => {
                    const f = title(slug);
                    return (
                      <li key={slug} className="flex items-center justify-between gap-3 text-[13px]">
                        <Link to={paths.feature(org, project, slug)} className="truncate no-underline">
                          {f?.title ?? slug}
                        </Link>
                        <span className="flex-none text-xs text-muted">{f ? stageLabel(f.state === 'done' ? 'done' : f.stage) : ''}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </FadeScroll>
    </div>
  );
}
