// Budget (mockup: Budget.dc.html). Budgets are optional: everything is Unlimited unless a limit is set
// on an organization or a project (a monthly amount and an optional daily cap). Shows spend today and
// this month per organization and project, the limits with approved raises, pending raise requests
// (approve here), when the nearest stop comes at the current pace, and spend per agent of one project.
import { ScrollBox, Stepped } from '../components/ui/scroll';
import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ApprovalActions } from '../components/work/ApprovalActions';
import { workApi, type BudgetOverview, type BudgetProject } from '../components/work/api';
import { BudgetDialog } from '../components/work/BudgetEditor';
import { budgetLabel, roleLabel, ColLabel, EmptyState, ErrorState, LoadingState, Meter, OrgCartouche, StatGrid, StatTile, usd, usdShort, useLiveReload } from '../components/work/ui';
import { PageHeader } from '../components/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardHeader } from '../components/ui/card';
import { Field, Select } from '../components/ui/input';
import { useApi } from '../hooks/useApi';
import { formatNumber, intlLocale, t } from '../lib/i18n';
import { useAuth } from '../auth/AuthProvider';
import { PhoneNote } from '../components/PhoneNote';
import { paths } from '../lib/paths';

type Editing = { kind: 'org'; id: string; name: string; current: BudgetOverview['organizations'][number]['budget'] } | { kind: 'project'; p: BudgetProject } | null;

function monthName(day: string): string {
  const ms = Date.parse(`${day}T12:00:00`);
  return Number.isNaN(ms) ? '' : new Date(ms).toLocaleDateString(intlLocale(), { month: 'long' });
}

function stopText(day: string, stop: number | null): string {
  if (stop === null) return '';
  const d = new Date(`${day.slice(0, 8)}${String(stop).padStart(2, '0')}T12:00:00`);
  return Number.isNaN(d.getTime()) ? t('day {n}', { n: formatNumber(stop) }) : d.toLocaleDateString(intlLocale(), { month: 'short', day: 'numeric' });
}

export default function Budget() {
  const { data, error, loading, reload } = useApi(() => workApi.budget(), []);
  useLiveReload(reload, (e) => e.type.startsWith('approval.') || e.type === 'agent.stopped');
  const { phone } = useAuth();
  const [editing, setEditing] = useState<Editing>(null);

  const all = useMemo(() => (data ? [...data.organizations.flatMap((o) => o.projects), ...data.standalone, ...data.shared] : []), [data]);

  function exportCsv() {
    if (!data) return;
    const rows = [['organization', 'project', 'budget', 'today_usd', 'month_usd', 'monthly_limit_usd', 'daily_limit_usd']];
    for (const p of all) rows.push([p.org_name ?? '', p.id, budgetLabel(p.budget), String(p.spent_today_usd), String(p.spent_month_usd), p.monthly_limit_usd === null ? '' : String(p.monthly_limit_usd), p.daily_limit_usd === null ? '' : String(p.daily_limit_usd)]);
    const csv = rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `deir-spend-${data.today}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const totals = data?.totals;
  const nearest = totals?.nearest_stop;
  return (
    <>
      <PageHeader
        crumbs={[{ label: t('Workspace') }, { label: t('Budget') }]}
        title={t('Budget')}
        description={t('Budgets are optional. Everything is Unlimited unless you set a limit; where you do, Deir pauses the agents at that hard stop and Horus asks you to raise it or wait.')}
        actions={
          <Button onClick={exportCsv} disabled={!data || !all.length}>
            <Download size={16} aria-hidden="true" />
            {t('Export CSV')}
          </Button>
        }
      />
      {error && !data ? <ErrorState message={error} onRetry={reload} /> : null}
      {loading && !data ? <LoadingState label={t('Loading spend')} /> : null}
      {data && totals ? (
        <>
          <PhoneNote>{t('Change budgets from the computer.')}</PhoneNote>
          <StatGrid label={t('Spend at a glance')}>
            <StatTile label={t('Spend today')} value={usd(totals.spend_today_usd)} note={t('Every project you can read')} />
            <StatTile label={t('This month')} value={usd(totals.spend_month_usd)} note={monthName(data.today)} />
            <StatTile label={t('Limits set')} value={formatNumber(totals.limits_set)} note={totals.limits_set ? t('The rest Unlimited') : t('Everything is Unlimited')} />
            <StatTile
              label={t('Nearest stop')}
              value={nearest && nearest.day !== null ? stopText(data.today, nearest.day) : t('None')}
              note={nearest ? t('{project} at the current pace', { project: nearest.project }) : t('No limit is in reach this month')}
              tone={nearest ? 'waiting' : 'neutral'}
            />
          </StatGrid>

          {!data.organizations.length && !data.standalone.length && !data.shared.length ? (
            <Card>
              <EmptyState title={t('Nothing to budget yet')}>{t('Add an organization or a project; each starts Unlimited and you can set a limit any time.')}</EmptyState>
            </Card>
          ) : null}

          {data.organizations.map((o) => (
            <Card key={o.id}>
              <div className="flex flex-wrap items-center gap-3">
                <OrgCartouche name={o.name} level={2} />
                <span className="text-[13px] text-muted">
                  {t('Organization budget:')} <b className="font-semibold text-ink-2">{budgetLabel(o.budget)}</b>
                </span>
                {o.can_manage && !phone ? (
                  <Button size="sm" className="ms-auto" onClick={() => setEditing({ kind: 'org', id: o.id, name: o.name, current: o.budget })}>
                    {o.budget.mode === 'limited' ? t('Edit limit') : t('Set a limit')}
                  </Button>
                ) : null}
              </div>
              <ProjectTable
                projects={o.projects}
                total={{ label: t('{org} total', { org: o.name }), budget: o.budget, today: o.spent_today_usd, month: o.spent_month_usd, monthlyLimit: o.monthly_limit_usd, dailyLimit: o.daily_limit_usd }}
                onEdit={(p) => setEditing({ kind: 'project', p })}
                onDecided={reload}
                today={data.today}
              />
            </Card>
          ))}
          {data.standalone.length ? (
            <Card>
              <CardHeader title={t('Standalone projects')} note={t("No organization: only each project's own budget applies")} />
              <ProjectTable projects={data.standalone} onEdit={(p) => setEditing({ kind: 'project', p })} onDecided={reload} today={data.today} />
            </Card>
          ) : null}
          {data.shared.length ? (
            <Card>
              <CardHeader title={t('Shared with you')} note={t('Projects where you have a project role')} />
              <ProjectTable projects={data.shared} onEdit={(p) => setEditing({ kind: 'project', p })} onDecided={reload} today={data.today} />
            </Card>
          ) : null}
          <AgentsCard projects={all.filter((p) => p.initialized)} />
        </>
      ) : null}
      <BudgetDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.kind === 'org' ? t('Budget of {name}', { name: editing.name }) : editing?.kind === 'project' ? t('Budget of {name}', { name: editing.p.id }) : t('Budget')}
        current={editing?.kind === 'org' ? editing.current : editing?.kind === 'project' ? editing.p.budget : null}
        note={
          editing?.kind === 'org'
            ? t('Covers the organization as a whole. Each project keeps its own budget too.')
            : editing?.kind === 'project'
              ? editing.p.org
                ? t('This project only. The organization budget still applies on top.')
                : t('A standalone project has only this budget.')
              : undefined
        }
        save={(policy) => (editing?.kind === 'org' ? workApi.setOrgBudget(editing.id, policy) : editing?.kind === 'project' ? workApi.setProjectBudget(editing.p.org, editing.p.id, policy) : Promise.resolve())}
        onSaved={reload}
      />
    </>
  );
}

function SpendCell({ value, limit, label }: { value: number; limit: number | null; label: string }) {
  return (
    <span className="flex min-w-[120px] flex-col gap-1">
      <span className="text-[13px]">
        <b className="font-semibold">{usd(value)}</b> <span className="text-muted">{limit !== null ? t('of {limit}', { limit: usdShort(limit) }) : t('Unlimited')}</span>
      </span>
      {limit !== null ? <Meter value={value} max={limit} label={label} /> : null}
    </span>
  );
}

function ProjectTable({
  projects,
  total,
  onEdit,
  onDecided,
  today,
}: {
  projects: BudgetProject[];
  total?: { label: string; budget: BudgetProject['budget']; today: number; month: number; monthlyLimit: number | null; dailyLimit: number | null };
  onEdit: (p: BudgetProject) => void;
  onDecided: () => void;
  today: string;
}) {
  const { phone } = useAuth();
  if (!projects.length) return <p className="m-0 text-[13px] text-muted">{t('No projects yet.')}</p>;
  return (
    <ScrollBox size="table" table className="-mx-5">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col" className="text-start">
              {t('Project')}
            </th>
            <th scope="col" className="text-start">
              {t('Budget')}
            </th>
            <th scope="col" className="text-start">
              {t('Today')}
            </th>
            <th scope="col" className="text-start">
              {t('This month')}
            </th>
          </tr>
        </thead>
        <tbody>
          <Stepped items={projects} as="tr">{(p) => (
            <tr key={`${p.org ?? ''}/${p.id}`}>
              <th scope="row" className="text-start">
                <span className="flex flex-col gap-0.5">
                  <Link to={paths.project(p.org, p.id)} className="font-mono text-[13px] font-semibold text-ink no-underline hover:text-lapis">
                    <bdi dir="ltr">{p.id}</bdi>
                  </Link>
                  {!p.initialized && !p.synced?.devices ? <span className="text-xs text-muted">{p.cloned ? t('Not initialized') : t('Not cloned yet')}</span> : null}
                  {p.blocked_by_budget ? (
                    <Badge tone="danger" dot className="self-start">
                      {t('Paused: {reason}', { reason: p.blocked_by_budget })}
                    </Badge>
                  ) : null}
                </span>
              </th>
              <td>
                <span className="flex flex-col items-start gap-1.5">
                  <span className="text-[13px] font-semibold">{budgetLabel(p.budget)}</span>
                  {p.budget.mode === 'limited' && p.stop_day !== null ? (
                    <span className="text-xs text-gold-ink">{t('Stop around {date} at this pace', { date: stopText(today, p.stop_day) })}</span>
                  ) : null}
                  {p.pending_raises.map((r) => (
                    <span key={r.id} className="flex flex-col gap-1.5 rounded-btn bg-gold-bg px-2.5 py-2 text-xs text-gold-ink">
                      <span>{t('Raise waits on you: {title}', { title: r.title })}</span>
                      <ApprovalActions approval={r} canDecide={r.canDecide} onDone={onDecided} approveLabel={t('Approve raise')} rejectLabel={t('Reject')} />
                    </span>
                  ))}
                  {p.can_manage_budget && !phone ? (
                    <Button variant="link" onClick={() => onEdit(p)} className="text-xs">
                      {p.budget.mode === 'limited' ? t('Edit limit') : t('Set a limit')}
                    </Button>
                  ) : null}
                </span>
              </td>
              <td>
                <SpendCell value={p.spent_today_usd} limit={p.daily_limit_usd} label={t('{name} today', { name: p.id })} />
              </td>
              <td>
                <SpendCell value={p.spent_month_usd} limit={p.monthly_limit_usd} label={t('{name} this month', { name: p.id })} />
              </td>
            </tr>
          )}</Stepped>
          {total ? (
            <tr className="bg-subtle">
              <th scope="row" className="text-start font-semibold">
                {total.label}
              </th>
              <td className="text-[13px] font-semibold">{budgetLabel(total.budget)}</td>
              <td>
                <SpendCell value={total.today} limit={total.dailyLimit} label={t('{name} today', { name: total.label })} />
              </td>
              <td>
                <SpendCell value={total.month} limit={total.monthlyLimit} label={t('{name} this month', { name: total.label })} />
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </ScrollBox>
  );
}

function AgentsCard({ projects }: { projects: BudgetProject[] }) {
  const [params, setParams] = useSearchParams();
  const busiest = [...projects].sort((a, b) => b.spent_month_usd - a.spent_month_usd)[0];
  const key = params.get('project') ?? (busiest ? `${busiest.org ?? ''}/${busiest.id}` : '');
  const p = projects.find((x) => `${x.org ?? ''}/${x.id}` === key) ?? busiest;
  if (!p) return null;
  const agents = [...p.agents].sort((a, b) => b.spent_month_usd - a.spent_month_usd);
  const month = agents.reduce((n, a) => n + a.spent_month_usd, 0);
  const today = agents.reduce((n, a) => n + a.spent_today_usd, 0);
  return (
    <Card>
      <CardHeader
        title={
          <>
            {t('Agents on')}{' '}
            <span dir="ltr" className="font-mono text-lg">
              {p.id}
            </span>
          </>
        }
        note={t('Model tier sets most of the cost.')}
        action={
          projects.length > 1 ? (
            <div className="min-w-[220px]">
              <Field label={t('Project')}>
                {({ id }) => (
                  <Select id={id} value={`${p.org ?? ''}/${p.id}`} onChange={(e) => setParams({ project: e.target.value }, { replace: true })}>
                    {projects.map((x) => (
                      <option key={`${x.org ?? ''}/${x.id}`} value={`${x.org ?? ''}/${x.id}`}>
                        {x.org_name ? `${x.org_name} / ` : ''}
                        {x.id}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          ) : undefined
        }
      />
      <ScrollBox size="table" table className="-mx-5">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col" className="text-start">
                {t('Agent')}
              </th>
              <th scope="col" className="text-start">
                {t('Runtime')}
              </th>
              <th scope="col" className="text-start">
                {t('Model tier')}
              </th>
              <th scope="col" className="text-start">
                {t('Today')}
              </th>
              <th scope="col" className="text-start">
                {t('This month')}
              </th>
              <th scope="col" className="text-start">
                {t('Share of month')}
              </th>
            </tr>
          </thead>
          <tbody>
            <Stepped items={agents} as="tr">{(a) => {
              const share = month > 0 ? Math.round((a.spent_month_usd / month) * 100) : 0;
              return (
                <tr key={a.role}>
                  <th scope="row" className="text-start">
                    <span className="flex flex-col">
                      <span className="font-semibold">{a.name}</span>
                      <span className="text-xs text-muted">{roleLabel(a.role)}</span>
                    </span>
                  </th>
                  <td className="text-[13px]">{a.runtime === 'claude-code' ? 'Claude Code' : a.runtime === 'codex' ? 'Codex' : 'AGENTS.md'}</td>
                  <td className="text-[13px] capitalize">{a.tier}</td>
                  <td className="text-[13px]">{usd(a.spent_today_usd)}</td>
                  <td className="text-[13px]">{usd(a.spent_month_usd)}</td>
                  <td>
                    <span className="flex min-w-[110px] items-center gap-2">
                      <span className="block h-1.5 flex-1 overflow-hidden rounded-full bg-band">
                        <span className="block h-full rounded-full bg-muted" style={{ width: `${share}%` }} />
                      </span>
                      <span className="w-9 text-end text-xs text-muted">{formatNumber(share / 100, { style: 'percent' })}</span>
                    </span>
                  </td>
                </tr>
              );
            }}</Stepped>
            <tr className="bg-subtle">
              <th scope="row" className="text-start font-semibold">
                {t('Total')}
              </th>
              <td />
              <td />
              <td className="text-[13px] font-semibold">{usd(today)}</td>
              <td className="text-[13px] font-semibold">{usd(month)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </ScrollBox>
      <p className="m-0 text-xs text-muted">
        <ColLabel className="me-2">{t('Note')}</ColLabel>
        {t('Spend is estimated from Claude Code transcripts by the Stop hooks and recorded whether or not a limit is set.')}
      </p>
    </Card>
  );
}
