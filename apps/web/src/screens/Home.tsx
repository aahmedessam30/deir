// Home (mockup: Main.dc.html): stat tiles in balanced rows on top, then what needs you (approve or reject
// right here) and who is working now, the organizations with their projects, standalone projects, and
// the latest activity. Refreshes when live events arrive.
import { useState } from 'react';
import { Link } from 'react-router';
import { useAuth, useUser } from '../auth/AuthProvider';
import { ActivityList } from '../components/work/ActivityList';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { workApi, type HomeData, type OrgSummary, type ProjectView } from '../components/work/api';
import {
  AgentAvatar, approvalKindLabel, budgetLabel, ColLabel, EmptyState, ErrorState, LiveBadge, LoadingState, OrgCartouche, requesterLabel, StatGrid, StatTile,
  stageLabel, usd, usdShort, useLiveReload, whereLabel,
} from '../components/work/ui';
import { UpdatesCard } from '../components/updates/UpdatesCard';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { ButtonLink } from '../components/ui/button';
import { Card, CardHeader, CardRow } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { ScrollBox, ShowMore, useStepped } from '../components/ui/scroll';
import { useApi } from '../hooks/useApi';
import { firstName, relativeTime } from '../lib/format';
import { formatNumber, t, tp } from '../lib/i18n';
import { paths } from '../lib/paths';

function greeting(now = new Date()): string {
  const h = now.getHours();
  return h < 12 ? t('Good morning') : h < 18 ? t('Good afternoon') : t('Good evening');
}

function across(names: string[]): string {
  if (!names.length) return '';
  if (names.length === 1) return t('across {name}', { name: names[0] ?? '' });
  if (names.length === 2) return t('across {a} and {b}', { a: names[0] ?? '', b: names[1] ?? '' });
  return tp(names.length, 'across {n} organization', 'across {n} organizations');
}

export default function Home() {
  const { phone } = useAuth();
  const user = useUser();
  const first = firstName(user.name);
  const { data, error, loading, reload } = useApi(() => workApi.home(), []);
  const live = useLiveReload(reload);

  const needs = data ? data.needs_you.approvals.length + data.needs_you.blocked.length : 0;
  const orgNames = data?.organizations.map((o) => o.name) ?? [];
  return (
    <>
      <PageHeader
        title={t('{greeting}, {name}', { greeting: greeting(), name: first })}
        description={
          data ? (
            <>
              <b className={needs ? 'font-semibold text-gold-ink' : 'font-semibold text-ink-2'}>{needs ? tp(needs, '{n} thing needs you', '{n} things need you') : t('Nothing needs you')}</b>
              {` · ${tp(data.stats.agents_working, '{n} agent working', '{n} agents working')} · ${t('{amount} spent today', { amount: usd(data.stats.spend_today_usd) })}`}
              {orgNames.length ? <> {across(orgNames)}</> : null}
            </>
          ) : (
            t('Your organizations, what waits on you and what your agents are doing.')
          )
        }
        actions={
          <>
            {phone ? null : <ButtonLink to={paths.addProject()}>{t('Add project')}</ButtonLink>}
            {!phone && (!data || data.can_add_org) ? (
              <ButtonLink to={paths.addOrganization()} variant="primary">
                {t('Add organization')}
              </ButtonLink>
            ) : null}
          </>
        }
      />
      {error && !data ? <ErrorState message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingState label={t('Loading your workspace')} /> : null}
      {data ? <HomeBody data={data} reload={reload} live={live} /> : null}
    </>
  );
}

/** From this many organizations on, a search shows above them. */
const SEARCH_FROM = 5;

function HomeBody({ data, reload, live }: { data: HomeData; reload: () => void; live: string }) {
  const { phone } = useAuth();
  const [find, setFind] = useState('');
  const s = data.stats;
  const nothing = !data.organizations.length && !data.standalone.length && !data.shared.length;
  if (nothing) {
    return (
      <Card>
        <EmptyState
          title={t('Start your first organization')}
          action={
            <>
              {data.can_add_org && !phone ? (
                <ButtonLink to={paths.addOrganization()} variant="primary">
                  {t('Add organization')}
                </ButtonLink>
              ) : null}
              {phone ? null : <ButtonLink to={paths.addProject()}>{t('Add a standalone project')}</ButtonLink>}
            </>
          }
        >
          {t('An organization is one company you run, with its own agents, projects and budget. A project can also stand alone, with no organization.')}
        </EmptyState>
      </Card>
    );
  }
  const byOrg = Object.entries(s.in_progress_by_org)
    .map(([k, n]) => t('{n} in {org}', { n: formatNumber(n), org: k }))
    .join(' · ');
  const orgCount = data.organizations.length;
  const q = find.trim().toLowerCase();
  const orgs = q && orgCount >= SEARCH_FROM ? data.organizations.filter((o) => [o.name, o.id, ...o.projects.flatMap((p) => [p.id, p.name])].some((x) => x.toLowerCase().includes(q))) : data.organizations;
  const projectCount = data.organizations.reduce((n, o) => n + o.projects.length, 0);
  return (
    <>
      <StatGrid label={t('This week at a glance')}>
        <StatTile label={t('Features done this week')} value={formatNumber(s.done_this_week)} note={t('Merged or shipped since Monday')} tone="done" />
        <StatTile label={t('In progress')} value={formatNumber(s.in_progress)} note={byOrg || t('No work in flight')} tone="live" />
        <StatTile label={t('Waiting on you')} value={formatNumber(s.waiting_on_you)} note={s.gates_waiting ? tp(s.gates_waiting, '{n} gate and approvals', '{n} gates and approvals') : t('Gates and approvals')} tone="waiting" to={paths.approvals()} />
        <StatTile label={t('Blocked')} value={formatNumber(s.blocked)} note={s.blocked_projects.length ? s.blocked_projects.join(t(', ')) : t('Nothing is stuck')} tone="danger" />
        <StatTile label={t('Agents working')} value={formatNumber(s.agents_working)} note={tp(s.working_projects, 'In {n} project', 'In {n} projects')} tone="live" to={paths.communications()} />
        <StatTile label={t('Spend this month')} value={usd(s.spend_month_usd)} note={t('{amount} today', { amount: usd(s.spend_today_usd) })} to={paths.budget()} />
      </StatGrid>

      <UpdatesCard />

      <CardRow min={480}>
        <NeedsYou data={data} reload={reload} />
        <WorkingNow data={data} live={live} />
      </CardRow>

      {orgCount ? (
        <section aria-labelledby="orgs-h" className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 id="orgs-h" className="m-0 font-display text-xl leading-[26px]">
              {t('Organizations')}
            </h2>
            <span className="text-[13px] text-muted">
              {t('{companies}, {projects}', { companies: tp(orgCount, '{n} company', '{n} companies'), projects: tp(projectCount, '{n} project', '{n} projects') })}
            </span>
            {orgCount >= SEARCH_FROM ? (
              <Input type="search" value={find} onChange={(e) => setFind(e.target.value)} aria-label={t('Find an organization or a project')} placeholder={t('Find an organization or a project')} className="w-full sm:ms-auto sm:w-72" />
            ) : null}
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(460px,100%),1fr))] gap-5">
            {orgs.map((o) => (
              <OrgCard key={o.id} org={o} />
            ))}
          </div>
          {orgs.length ? null : <p className="m-0 text-[13px] text-muted">{t('No organization or project matches.')}</p>}
        </section>
      ) : null}

      {data.standalone.length || data.shared.length ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(460px,100%),1fr))] gap-5">
          {data.standalone.length ? <ProjectsCard title={t('Standalone projects')} note={t('No organization: each has only its own budget')} projects={data.standalone} /> : null}
          {data.shared.length ? <ProjectsCard title={t('Shared with you')} note={t('Projects where you have a project role')} projects={data.shared} /> : null}
        </div>
      ) : null}

      <Card>
        <CardHeader title={t('Activity')} note={t('Latest events across your projects')} action={<LiveBadge status={live} />} />
        {data.activity.length ? <ActivityList events={data.activity} /> : <p className="m-0 text-[13px] text-muted">{t('No events yet. They appear here as your agents work.')}</p>}
      </Card>
    </>
  );
}

function NeedsYou({ data, reload }: { data: HomeData; reload: () => void }) {
  const { approvals, blocked } = data.needs_you;
  const total = approvals.length + blocked.length;
  const stepA = useStepped(approvals);
  const stepB = useStepped(blocked);
  return (
    <Card>
      <CardHeader
        title={t('Needs you')}
        note={total ? `${tp(approvals.length, '{n} approval', '{n} approvals')} · ${t('{n} blocked', { n: formatNumber(blocked.length) })}` : undefined}
        action={
          <Link to={paths.approvals()} className="text-[13px] font-semibold no-underline">
            {t('Open approvals')}
          </Link>
        }
      />
      {total ? (
        <ScrollBox label={t('Needs you, scrolls')} bleed>
        <ul className="m-0 list-none p-0">
          {stepA.shown.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line py-3">
              <span className="w-[112px] flex-none">
                <Badge tone="waiting">{approvalKindLabel(a)}</Badge>
              </span>
              <span className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
                <span className="font-semibold">{a.title}</span>
                <span className="text-[13px] text-muted">
                  {a.feature ? (
                    <Link to={paths.feature(a.company, a.project, a.feature)} className="text-muted no-underline hover:text-ink">
                      {whereLabel(a.org_name, a.project)}
                    </Link>
                  ) : (
                    whereLabel(a.org_name, a.project)
                  )}{' '}
                  · {requesterLabel(a.requested_by)} · {relativeTime(a.requested_at)}
                </span>
              </span>
              <ApprovalActions approval={a} canDecide={a.canDecide} onDone={reload} rejectLabel={t('Reject')} />
            </li>
          ))}
          <ShowMore as="li" rest={stepA.rest} more={stepA.more} />
          {stepB.shown.map((b) => (
            <li key={`${b.project}-${b.feature}-${b.role}`} className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line py-3">
              <span className="w-[112px] flex-none">
                <Badge tone="danger" dot>
                  {t('Blocked')}
                </Badge>
              </span>
              <span className="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
                <span className="font-semibold">
                  {b.project}: {b.note || t('{title} is stuck', { title: b.title })}
                </span>
                <span className="text-[13px] text-muted">
                  {whereLabel(b.org_name, b.project)} · {t('{name} stopped and is waiting', { name: b.name })} · {relativeTime(b.at)}
                </span>
              </span>
              <ButtonLink size="sm" to={paths.feature(b.company, b.project, b.feature)}>
                {t('Open')}
              </ButtonLink>
            </li>
          ))}
          <ShowMore as="li" rest={stepB.rest} more={stepB.more} />
        </ul>
        </ScrollBox>
      ) : (
        <EmptyState title={t('Nothing waits for you')}>{t('Every gate is cleared. When an agent needs a decision, it lands here and Horus tells you in your Claude Code session.')}</EmptyState>
      )}
    </Card>
  );
}

function WorkingNow({ data, live }: { data: HomeData; live: string }) {
  const working = useStepped(data.working);
  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2.5">
            {t('Working now')} <LiveBadge status={live} />
          </span>
        }
        note={data.working.length ? tp(data.working.length, '{n} agent holding work', '{n} agents holding work') : undefined}
        action={
          <Link to={paths.communications()} className="text-[13px] font-semibold no-underline">
            {t('Open communications')}
          </Link>
        }
      />
      {data.working.length ? (
        <ScrollBox label={t('Working now, scrolls')} bleed>
        <ul className="m-0 list-none p-0">
          {working.shown.map((w) => (
            <li key={`${w.project}-${w.feature}-${w.role}`} className="flex items-center gap-3 border-t border-line py-[11px]">
              <AgentAvatar name={w.name} live />
              <span className="flex min-w-0 flex-auto flex-col gap-px">
                <span>
                  <b className="font-semibold">{w.name}</b> <span className="text-ink-2">{t(w.status === 'working' ? 'works on {title}' : 'has {title}', { title: w.title })}</span>
                </span>
                <Link to={paths.feature(w.company, w.project, w.feature)} className="text-[13px] text-muted no-underline hover:text-ink">
                  {w.project} · {stageLabel(w.stage)}
                </Link>
              </span>
              <span className="flex-none font-mono text-xs text-muted">{relativeTime(w.since)}</span>
            </li>
          ))}
          <ShowMore as="li" rest={working.rest} more={working.more} />
        </ul>
        </ScrollBox>
      ) : (
        <EmptyState title={t('No agent is working right now')}>{t('Send Horus a request in your Claude Code session and the agents it hands work to show up here.')}</EmptyState>
      )}
    </Card>
  );
}

function projectLine(p: ProjectView): string {
  if (!p.cloned && !p.synced?.devices) return p.registry_status === 'planned' ? t('Planned · not cloned yet') : t('Not cloned on this machine yet');
  if (!p.initialized && !p.synced?.devices) return t('Cloned · run "deir init" in it');
  if (p.features.blocked) return tp(p.features.blocked, 'Blocked · {n} item', 'Blocked · {n} items');
  if (p.features.in_flight) return `${t('{n} in flight', { n: formatNumber(p.features.in_flight) })}${p.release ? ` · ${p.release}` : ''}`;
  if (p.status === 'new') return t('Empty repo · waiting for a first brief');
  return t('No work yet');
}

function ProjectRow({ p }: { p: ProjectView }) {
  const blocked = p.blocked.length > 0;
  return (
    <li className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,0.7fr)_minmax(0,1fr)] items-center gap-3.5 border-t border-line py-[11px]">
      <span className="flex min-w-0 flex-col gap-0.5">
        <Link to={paths.project(p.org, p.id)} className="font-mono text-[13px] font-semibold text-ink no-underline [overflow-wrap:anywhere] hover:text-lapis">
          {p.id}
        </Link>
        <span className="text-xs text-muted">{projectLine(p)}</span>
      </span>
      <span>
        {blocked ? (
          <Badge tone="danger" dot>
            {t('{name} waiting', { name: p.blocked[0]?.name ?? '' })}
          </Badge>
        ) : p.working.length ? (
          <Badge tone="live" dot>
            {t('{n} live', { n: formatNumber(p.working.length) })}
          </Badge>
        ) : (
          <Badge>{t('Idle')}</Badge>
        )}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[13px] font-semibold">{usd(p.spent_month_usd)}</span>
        <span className="text-xs text-muted">{p.monthly_limit_usd !== null ? t('of {amount}', { amount: usdShort(p.monthly_limit_usd) }) : t('Unlimited')}</span>
      </span>
    </li>
  );
}

function OrgCard({ org }: { org: OrgSummary }) {
  const { phone } = useAuth();
  const listed = org.projects.filter((p) => p.registry_status !== 'planned' || p.cloned);
  const planned = org.projects.filter((p) => p.registry_status === 'planned' && !p.cloned);
  const projects = useStepped(listed);
  return (
    <article className="flex h-[320px] min-w-0 flex-col gap-3 rounded-card border border-line bg-surface px-[22px] py-5 shadow-card">
      <div className="flex flex-wrap items-center gap-3">
        <OrgCartouche name={org.name} />
        <span className="text-[13px] text-muted">
          {t(org.template.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()))}
          {org.git_owner ? (
            <>
              {' · '}
              <bdi dir="ltr" className="font-mono text-[12px]">{org.git_owner.owner}</bdi>
            </>
          ) : null}
        </span>
        <Link to={paths.org(org.id)} className="ms-auto whitespace-nowrap text-[13px] font-semibold no-underline">
          {t('Open')}
        </Link>
      </div>
      {listed.length ? (
        <>
          <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,0.7fr)_minmax(0,1fr)] gap-3.5 pt-1">
            <ColLabel>{t('Project')}</ColLabel>
            <ColLabel>{t('Agents')}</ColLabel>
            <ColLabel>{t('This month')}</ColLabel>
          </div>
          <ScrollBox size="short" label={t('Projects, scrolls')} bleed className="max-h-none flex-1">
            <ul className="m-0 list-none p-0">
              {projects.shown.map((p) => (
                <ProjectRow key={p.id} p={p} />
              ))}
              <ShowMore as="li" rest={projects.rest} more={projects.more} />
            </ul>
          </ScrollBox>
        </>
      ) : (
        <p className="m-0 text-[13px] text-muted">
          {t('No projects yet.')}{' '}
          {phone ? null : (
            <Link to={paths.addProject(org.id)} className="font-semibold no-underline">
              {t('Add a project')}
            </Link>
          )}
        </p>
      )}
      {planned.length ? (
        <div className="relative flex max-h-[76px] flex-none flex-wrap items-center gap-2 overflow-y-auto" tabIndex={0} data-scrollbox="" aria-label={t('Planned projects, scrolls')}>
          {planned.map((p) => (
            <Link key={p.id} to={paths.project(p.org, p.id)} className="inline-flex h-[22px] items-center rounded-full border border-dashed border-faint px-2 font-mono text-[11.5px] font-semibold text-muted no-underline hover:text-ink">
              {p.id}
            </Link>
          ))}
          <span className="text-xs text-muted">{t('planned')}</span>
        </div>
      ) : null}
      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3 text-[13px] text-muted">
        <span>
          {t('Organization budget:')} <b className="font-semibold text-ink-2">{budgetLabel(org.budget)}</b>
        </span>
        <span>
          {t(org.monthly_limit_usd !== null ? '{amount} used' : '{amount} this month', { amount: usd(org.spent_month_usd) })}
        </span>
        {org.pending_approvals ? <span className="text-gold-ink">{tp(org.pending_approvals, '{n} approval', '{n} approvals')}</span> : null}
        {org.blocked ? <span className="text-ochre">{t('{n} blocked', { n: formatNumber(org.blocked) })}</span> : null}
      </div>
    </article>
  );
}

function ProjectsCard({ title, note, projects }: { title: string; note: string; projects: ProjectView[] }) {
  const stepped = useStepped(projects);
  return (
    <Card>
      <CardHeader title={title} note={note} />
      <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,0.7fr)_minmax(0,1fr)] gap-3.5">
        <ColLabel>{t('Project')}</ColLabel>
        <ColLabel>{t('Agents')}</ColLabel>
        <ColLabel>{t('This month')}</ColLabel>
      </div>
      <ScrollBox size="short" label={t('Projects, scrolls')} bleed>
        <ul className="m-0 list-none p-0">
          {stepped.shown.map((p) => (
            <ProjectRow key={`${p.org ?? ''}/${p.id}`} p={p} />
          ))}
          <ShowMore as="li" rest={stepped.rest} more={stepped.more} />
        </ul>
      </ScrollBox>
    </Card>
  );
}
