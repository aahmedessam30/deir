// Budgets: what each project spent today with its check, the budget screen (organizations and projects with
// spend, limits, forecasts and pending raises), and setting a budget: an organization's (its owner) or a
// project's (both scopes; the organization's owner, a project owner, or for a standalone one the workspace
// owner). A feature's cost, and the most it may cost, follow the project's permissions. An agent never changes
// its own budget.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put, Query } from '@nestjs/common';
import {
  allAgents, asNumber, asRecord, budgetProblems, budgetReport, can, canDecideOn, canProject, cents, checkBudget, companyExists, daysInMonth, describeBudget, featureLimit, findAgent, findProjectEntry, hasFeature,
  listCompanies, loadCompany, loadFeature, loadScope, orgOf, parseBudgetPolicy, projectBudget, setCompanyBudget, setFeatureBudget, setProjectBudget, type BudgetPolicy, type Principal,
} from '@deir/core';
import { syncedFeatures, syncKey } from '../../common/synced.js';
import { featureSpendOf, isSynced, orgSummaryOf, readableProjectsOf, spendOf, type ProjectSummary } from '../../common/views.js';
import { allContexts, canCtx, need, needProject, projectContext, projectLabel } from '../../common/access.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** A budget from a request body, or 400 with what is wrong. */
function budgetOf(raw: unknown): BudgetPolicy {
  const body = asRecord(raw);
  const problems = budgetProblems(body);
  if (problems.length || body.mode === undefined) throw new HttpError(400, problems.join('; ') || 'budget.mode must be unlimited or limited');
  return parseBudgetPolicy(body).policy;
}

@Controller('api')
export class BudgetController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  @Get('budget')
  budget(@User() user: Principal): unknown {
    const home = this.home;
    return {
      today: budgetReport(home).filter((r) => canProject(user, 'read', r.company || null, r.project)),
      organizations: listCompanies(home)
        .filter((id) => can(user, 'read', id))
        .map((id) => {
          const co = loadCompany(id, home);
          return { company: id, budget: co.budget, summary: describeBudget(co.budget) };
        }),
      projects: allContexts(home, this.options.mode === 'server')
        .filter((ctx) => canCtx(user, 'read', ctx))
        .map((ctx) => {
          const policy = projectBudget(home, ctx.company, ctx.project);
          const { project: projectStatus, ...check } = checkBudget(home, ctx.company, ctx.project);
          return { company: orgOf(ctx.company), project: ctx.project.id, budget: policy, summary: describeBudget(policy), projectStatus, ...check };
        }),
    };
  }

  // Budget: every organization and every registered project the person can read (cloned or not), with
  // budgets, spend today and this month, limits (with approved raises), forecasts and pending raises.
  @Get('budget/overview')
  overview(@User() user: Principal): unknown {
    const home = this.home;
    const spend = spendOf(home, this.options.mode === 'server');
    const rows = readableProjectsOf(home, user, spend, undefined, this.options.mode === 'server');
    const orgIds = listCompanies(home).filter((id) => can(user, 'read', id));
    const withAgents = (r: ProjectSummary) => ({
      ...r.view,
      pending_raises: r.pending.filter((a) => a.kind === 'budget').map((a) => ({ ...a, canDecide: canDecideOn(user, a.kind, r.view.org, r.view.id) })),
      agents: (r.company ? allAgents(r.company) : [])
        .map((a) => {
          const sp = spend.get(`${r.view.org ?? ''}/${r.view.id}/${a.role}`) ?? { today_usd: 0, month_usd: 0 };
          return { role: a.role, name: a.name, runtime: a.runtime, tier: a.tier, enabled: a.enabled, spent_today_usd: cents(sp.today_usd), spent_month_usd: cents(sp.month_usd) };
        })
        .filter((a) => a.enabled || a.spent_month_usd > 0),
    });
    const projects = rows.map(withAgents);
    const limited = [...orgIds.filter((id) => loadCompany(id, home).budget.mode === 'limited'), ...projects.filter((p) => p.budget.mode === 'limited')];
    const stops = projects.filter((p) => p.stop_day !== null).sort((a, b) => (a.stop_day ?? 99) - (b.stop_day ?? 99));
    const day = new Date();
    return {
      today: `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`,
      days_in_month: daysInMonth(),
      totals: {
        spend_today_usd: cents(projects.reduce((n, p) => n + p.spent_today_usd, 0)),
        spend_month_usd: cents(projects.reduce((n, p) => n + p.spent_month_usd, 0)),
        limits_set: limited.length,
        nearest_stop: stops[0] ? { org: stops[0].org, project: stops[0].id, day: stops[0].stop_day } : null,
      },
      organizations: orgIds.map((id) => ({ ...orgSummaryOf(home, user, id, rows, spend), projects: projects.filter((p) => p.org === id) })),
      standalone: projects.filter((p) => p.org === null),
      shared: projects.filter((p) => p.org !== null && !orgIds.includes(p.org)),
    };
  }

  @Put('companies/:org/budget')
  setOrg(@User() user: Principal, @Param('org') org: string, @Body() body: unknown): unknown {
    need(user, 'manage_budget', org);
    if (!companyExists(org, this.home)) throw new HttpError(404, `no company ${org}`);
    const policy = budgetOf(body);
    setCompanyBudget(org, policy, this.home);
    return { company: org, budget: policy, summary: describeBudget(policy) };
  }

  @Put('companies/:org/projects/:project/budget')
  setOrgProject(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.setProject(user, org, project, body);
  }
  @Put('projects/:project/budget')
  setOneProject(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.setProject(user, org || null, project, body);
  }

  @Delete('companies/:org/projects/:project/budget')
  @HttpCode(200)
  clearOrgProject(@User() user: Principal, @Param('org') org: string, @Param('project') project: string): unknown {
    return this.clearProject(user, org, project);
  }
  @Delete('projects/:project/budget')
  @HttpCode(200)
  clearOneProject(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string): unknown {
    return this.clearProject(user, org || null, project);
  }

  // One feature: what it cost so far (in all, by agent, by day), and the most it may cost.
  @Get('companies/:org/projects/:project/features/:feature/cost')
  orgFeatureCost(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.featureCost(user, org, project, feature);
  }
  @Get('projects/:project/features/:feature/cost')
  oneFeatureCost(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.featureCost(user, org || null, project, feature);
  }

  @Put('companies/:org/projects/:project/features/:feature/budget')
  setOrgFeature(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.setFeature(user, org, project, feature, body);
  }
  @Put('projects/:project/features/:feature/budget')
  setOneFeature(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.setFeature(user, org || null, project, feature, body);
  }

  private featureCost(user: Principal, org: string | null, project: string, feature: string): unknown {
    needProject(user, 'read', org, project);
    const entry = findProjectEntry(org, project, this.home);
    if (!entry) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    const synced = isSynced(this.home, org, entry, this.options.mode === 'server');
    const root = synced ? null : projectContext(this.home, org, project).project.root;
    if (root ? !hasFeature(root, feature) : !syncedFeatures(this.home, syncKey(org, project)).some((f) => f.slug === feature)) throw new HttpError(404, `no feature ${feature}`);
    const cost = featureSpendOf(this.home, org, project, synced).features.get(feature);
    const company = loadScope(org, this.home);
    const limit = root ? featureLimit(root, feature) : null;
    return {
      feature,
      spent_usd: cents(cost?.usd ?? 0),
      input_tokens: cost?.input_tokens ?? 0,
      output_tokens: cost?.output_tokens ?? 0,
      agents: (cost?.agents ?? []).map((a) => ({ role: a.agent, name: findAgent(company, a.agent)?.name ?? a.agent, usd: cents(a.usd) })),
      days: (cost?.days ?? []).map((d) => ({ day: d.day, usd: cents(d.usd) })),
      max_usd: limit?.baseUsd ?? null,
      limit_usd: limit?.limitUsd ?? null,
      // The limit of a synced project's feature is kept, and changed, on the laptop.
      synced,
      can_manage_budget: !synced && canProject(user, 'manage_budget', org, project),
    };
  }

  private setFeature(user: Principal, org: string | null, project: string, feature: string, raw: unknown): unknown {
    needProject(user, 'manage_budget', org, project);
    const { root } = projectContext(this.home, org, project, this.options.mode === 'server').project;
    if (!hasFeature(root, feature)) throw new HttpError(404, `no feature ${feature}`);
    const body = asRecord(raw);
    const max = asNumber(body.max_usd, NaN);
    if (body.mode !== 'unlimited' && body.mode !== 'limited') throw new HttpError(400, 'mode must be unlimited or limited');
    if (body.mode === 'limited' && !(Number.isFinite(max) && max > 0)) throw new HttpError(400, 'a limited feature needs max_usd (a number above 0)');
    setFeatureBudget(root, feature, body.mode === 'limited' ? max : undefined);
    return { company: org, project, feature, max_usd: loadFeature(root, feature).budget?.max_usd ?? null };
  }

  private setProject(user: Principal, org: string | null, project: string, body: unknown): unknown {
    needProject(user, 'manage_budget', org, project);
    if (!findProjectEntry(org, project, this.home)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    const policy = budgetOf(body);
    setProjectBudget(org, project, policy, this.home);
    return { company: org, project, budget: policy, summary: describeBudget(policy) };
  }

  private clearProject(user: Principal, org: string | null, project: string): unknown {
    needProject(user, 'manage_budget', org, project);
    if (!findProjectEntry(org, project, this.home)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    setProjectBudget(org, project, undefined, this.home);
    return { ok: true, message: 'the project now uses its project.yaml budget, or none (unlimited)' };
  }
}
