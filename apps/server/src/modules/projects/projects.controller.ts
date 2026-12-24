// The screens' views and one project's routes: home, activity, an organization's overview, and for a project
// (both scopes: /api/companies/<org>/projects/<id> and /api/projects/<id>?org=) its files, its overview, a
// feature's graph, the flow choice, a feature's preview link and, on a linked laptop, whether it syncs.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  allAgents, asRecord, asString, buildGraph, CORE_ROLES, can, canDecideOn, canProject, cents, companyExists, compareFlows, departmentView, describeBudget, describeProjectGuard, findProjectEntry, listApprovals, listCompanies,
  linkStatus, listFeatures, listLanes, listReleases, loadCompany, loadFeature, loadLane, loadScope, readRepoSkills, repoInfo, roleInProject, saveProject,
  setProjectSync, setProjectTextSharing, syncSkipped, textShared, updateFeature, type Principal,
} from '@deir/core';
import { eventView, isSynced, latestEvents, featureSpendOf, orgSummaryOf, projectSummary, readableProjectsOf, SAFE_ID, SAFE_PROJECT_ID, spendOf, weekStart } from '../../common/views.js';
import { syncedApprovals, syncedFeatures, syncedGraph, syncKey } from '../../common/synced.js';
import { need, needProject, projectContext, projectLabel } from '../../common/access.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

const ORG = 'companies/:org/projects/:project';

/** Owners and admins of the project (organization or project role) may turn its sync off and on. */
const canSync = (user: Principal, org: string | null, project: string): boolean => canProject(user, 'change_sync', org, project);

/** Whether this laptop is linked and whether the project goes up to the server. */
const syncView = (home: string, org: string | null, project: string) => ({
  linked: linkStatus(home).linked,
  on: !syncSkipped(home).has(`${org ?? '-'}/${project}`),
  share_text: textShared(home).has(`${org ?? '-'}/${project}`),
});
const ONE = 'projects/:project';

@Controller('api')
export class ProjectsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  /** Server mode: projects that linked laptops sent data for, or with no clone here, show what linked laptops synced. */
  private get server(): boolean {
    return this.options.mode === 'server';
  }

  // Home: stat tiles, what needs the person, who is working, organizations with their projects, activity.
  @Get('home')
  homeView(@User() user: Principal): unknown {
    const home = this.home;
    const spend = spendOf(home, this.server);
    const rows = readableProjectsOf(home, user, spend, undefined, this.server);
    const orgIds = listCompanies(home).filter((id) => can(user, 'read', id));
    const since = weekStart();
    const all = rows.flatMap((r) => r.features.map((f) => ({ f, r })));
    const open = all.filter(({ f }) => f.state !== 'done');
    const working = rows.flatMap((r) => r.view.working.map((w) => ({ ...w, company: r.view.org, org_name: r.view.org_name, project: r.view.id })));
    const approvals = rows.flatMap((r) =>
      r.pending.map((a) => ({
        ...a,
        company: r.view.org,
        org_name: r.view.org_name,
        project: r.view.id,
        feature_title: a.feature ? r.features.find((f) => f.slug === a.feature)?.title ?? null : null,
        canDecide: canDecideOn(user, a.kind, r.view.org, r.view.id),
      })),
    );
    approvals.sort((a, b) => b.requested_at.localeCompare(a.requested_at));
    const blocked = rows.flatMap((r) => r.view.blocked.map((b) => ({ ...b, company: r.view.org, org_name: r.view.org_name, project: r.view.id })));
    const activity = rows
      .flatMap((r) => latestEvents(home, r, 15).map((e) => eventView(e, r)))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 12);
    const byOrg: Record<string, number> = {};
    for (const { r } of open) {
      const k = r.view.org_name ?? 'Standalone';
      byOrg[k] = (byOrg[k] ?? 0) + 1;
    }
    return {
      mode: this.options.mode,
      user: { id: user.id, name: user.name, workspaceOwner: user.workspaceOwner },
      stats: {
        done_this_week: all.filter(({ f }) => f.done_at !== null && f.done_at >= since).length,
        in_progress: open.length,
        in_progress_by_org: byOrg,
        waiting_on_you: approvals.length,
        gates_waiting: approvals.filter((a) => a.kind === 'G1' || a.kind === 'G2' || a.kind === 'GD').length,
        blocked: blocked.length,
        blocked_projects: [...new Set(blocked.map((b) => b.project))],
        agents_working: new Set(working.map((w) => `${w.company ?? ''}/${w.project}/${w.role}`)).size,
        working_projects: new Set(working.map((w) => `${w.company ?? ''}/${w.project}`)).size,
        spend_today_usd: cents(rows.reduce((n, r) => n + r.view.spent_today_usd, 0)),
        spend_month_usd: cents(rows.reduce((n, r) => n + r.view.spent_month_usd, 0)),
      },
      needs_you: { approvals, blocked },
      working,
      organizations: orgIds.map((id) => orgSummaryOf(home, user, id, rows, spend)),
      standalone: rows.filter((r) => r.view.org === null).map((r) => r.view),
      shared: rows.filter((r) => r.view.org !== null && !orgIds.includes(r.view.org)).map((r) => r.view),
      activity,
      can_add_org: user.workspaceOwner,
    };
  }

  // Recent events, newest first: ?org=<id>|none, ?project=<id>, ?feature=<slug>, ?limit= (max 200).
  @Get('activity')
  activity(@User() user: Principal, @Query('org') org?: string, @Query('project') project?: string, @Query('feature') rawFeature?: string, @Query('limit') rawLimit?: string): unknown {
    const home = this.home;
    const feature = rawFeature || undefined;
    const limit = Math.min(200, Math.max(1, Number(rawLimit) || 30));
    const spend = spendOf(home, this.server);
    const rows = readableProjectsOf(home, user, spend, (o) => org === undefined || (org === 'none' ? o === null : o === org), this.server).filter((r) => !project || r.view.id === project);
    const events = rows
      .flatMap((r) => latestEvents(home, r, limit, feature).map((e) => eventView(e, r)))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit);
    return { events };
  }

  // One organization's screen: departments and agents with who is working, projects, budget and spend.
  @Get('companies/:org/overview')
  orgOverview(@User() user: Principal, @Param('org') org: string): unknown {
    const home = this.home;
    if (!SAFE_ID.test(org)) throw new HttpError(404, `no company ${org}`);
    need(user, 'read', org);
    if (!companyExists(org, home)) throw new HttpError(404, `no company ${org}`);
    const spend = spendOf(home, this.server);
    const rows = readableProjectsOf(home, user, spend, (o) => o === org, this.server);
    const co = loadCompany(org, home);
    const busy = new Map<string, { project: string; feature: string; title: string; stage: string }[]>();
    for (const r of rows) for (const w of r.view.working) busy.set(w.role, [...(busy.get(w.role) ?? []), { project: r.view.id, feature: w.feature, title: w.title, stage: w.stage }]);
    // How many projects each agent is in (those with their files on this computer).
    const inProjects = new Map<string, number>();
    for (const r of rows) for (const a of r.ctx ? allAgents(r.ctx.company) : []) if (a.enabled) inProjects.set(a.role, (inProjects.get(a.role) ?? 0) + 1);
    return {
      ...orgSummaryOf(home, user, org, rows, spend),
      can_manage_members: can(user, 'manage_members', org),
      can_add_project: can(user, 'manage_org', org),
      departments: co.departments.map((d) => ({
        ...departmentView(d),
        agents: d.agents.map((a) => ({
          role: a.role,
          name: a.name,
          description: a.description,
          tier: a.tier,
          runtime: a.runtime,
          enabled: a.enabled,
          perRelease: a.perRelease,
          custom: a.custom === true,
          projects: inProjects.get(a.role) ?? 0,
          working: busy.get(a.role) ?? [],
          spent_month_usd: cents(rows.reduce((n, r) => n + (spend.get(`${org}/${r.view.id}/${a.role}`)?.month_usd ?? 0) + (a.slug !== a.role ? spend.get(`${org}/${r.view.id}/${a.slug}`)?.month_usd ?? 0 : 0), 0)),
        })),
      })),
    };
  }

  // ---- One project, both scopes ----

  @Get(ORG)
  orgProject(@User() user: Principal, @Param('org') org: string, @Param('project') project: string): unknown {
    return this.project(user, org, project);
  }
  @Get(ONE)
  oneProject(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string): unknown {
    return this.project(user, org || null, project);
  }

  @Get(`${ORG}/overview`)
  orgProjectOverview(@User() user: Principal, @Param('org') org: string, @Param('project') project: string): unknown {
    return this.overview(user, org, project);
  }
  @Get(`${ONE}/overview`)
  oneProjectOverview(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string): unknown {
    return this.overview(user, org || null, project);
  }

  @Get(`${ORG}/features/:feature/graph`)
  orgGraph(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.graph(user, org, project, feature);
  }
  @Get(`${ONE}/features/:feature/graph`)
  oneGraph(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.graph(user, org || null, project, feature);
  }

  @Post(`${ORG}/flows`)
  @HttpCode(200)
  orgFlows(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.flows(user, org, project, body);
  }
  @Post(`${ONE}/flows`)
  @HttpCode(200)
  oneFlows(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.flows(user, org || null, project, body);
  }

  @Post(`${ORG}/features/:feature/preview`)
  @HttpCode(200)
  orgPreview(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.preview(user, org, project, feature, body);
  }
  @Post(`${ONE}/features/:feature/preview`)
  @HttpCode(200)
  onePreview(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string, @Body() body: unknown): unknown {
    return this.preview(user, org || null, project, feature, body);
  }

  @Post(`${ORG}/sync`)
  @HttpCode(200)
  orgSync(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.sync(user, org, project, body);
  }
  @Post(`${ONE}/sync`)
  @HttpCode(200)
  oneSync(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.sync(user, org || null, project, body);
  }

  /** The project's own files: its config, features, releases and approvals. */
  private project(user: Principal, org: string | null, project: string): unknown {
    needProject(user, 'read', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    const root = ctx.project.root;
    return {
      org,
      role: roleInProject(user, org, project),
      project: ctx.project,
      features: listFeatures(root).map((f) => loadFeature(root, f)),
      releases: listReleases(root),
      approvals: listApprovals(root),
    };
  }

  /** One project's screen: what the project route gives, plus budget, staffing, permissions and release details. */
  private overview(user: Principal, org: string | null, project: string): unknown {
    const home = this.home;
    if ((org !== null && !SAFE_ID.test(org)) || !SAFE_PROJECT_ID.test(project)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    needProject(user, 'read', org, project);
    const entry = findProjectEntry(org, project, home);
    if (!entry) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    const spend = spendOf(home, this.server);
    const s = projectSummary(home, user, org, entry, spend, this.server);
    const company = s.company ?? (org ? loadCompany(org, home) : null);
    const cost = featureSpendOf(home, org, project, !!s.synced);
    return {
      project: s.view,
      config: s.ctx ? { lanes: s.ctx.project.lanes, has_ui: s.ctx.project.has_ui, runtimes: s.ctx.project.runtimes, stack_pending: s.ctx.project.stack_proposed_by === 'architect' } : null,
      repo: s.ctx ? repoInfo(s.ctx.project.root) : null,
      guard: s.ctx ? describeProjectGuard(s.ctx.project) : null,
      repo_skills: s.ctx
        ? (() => {
            const scan = readRepoSkills(s.ctx.project.root);
            return { skills: scan.skills, tools: scan.tools, covers: scan.covers, flows: compareFlows(s.ctx.project.root, s.ctx.project, scan), skill_sources: s.ctx.project.skill_sources ?? {} };
          })()
        : null,
      departments: company
        ? company.departments.map((d) => ({ ...departmentView(d), setting: s.ctx?.project.departments?.[d.id] ?? null, on: d.agents.some((a) => a.enabled), per_release: d.agents.length > 0 && d.agents.every((a) => a.perRelease) }))
        : [],
      features: s.features.map((f) => ({ ...f, spent_usd: cents(cost.features.get(f.slug)?.usd ?? 0) })),
      unlinked_spend_usd: cents(cost.unlinked_usd),
      releases: s.releases,
      approvals: (s.ctx ? listApprovals(s.ctx.project.root) : s.synced ? syncedApprovals(home, syncKey(org, project)) : [])
        .map((a) => ({ ...a, canDecide: canDecideOn(user, a.kind, org, project) })),
      org_budget: org && company ? { budget: company.budget, summary: describeBudget(company.budget) } : null,
      lanes: listLanes().map((name) => {
        try {
          const lane = loadLane(name);
          return { name, description: lane.description, gates: lane.steps.filter((st) => st.gate).map((st) => st.gate as string), steps: lane.steps.map((st) => st.id) };
        } catch {
          return { name, description: '', gates: [], steps: [] };
        }
      }),
      agents: company
        ? company.departments.flatMap((d) =>
            d.agents.map((a) => ({
              role: a.role,
              name: a.name,
              department: d.name,
              department_id: d.id,
              description: a.description,
              tier: a.tier,
              runtime: a.runtime,
              enabled: a.enabled,
              unstaffed: a.unstaffed === true,
              core: CORE_ROLES.includes(a.role),
              perRelease: a.perRelease,
              custom: a.custom === true,
              spent_today_usd: cents(spend.get(`${org ?? ''}/${project}/${a.role}`)?.today_usd ?? 0),
              spent_month_usd: cents(spend.get(`${org ?? ''}/${project}/${a.role}`)?.month_usd ?? 0),
            })),
          )
        : [],
      can: {
        swap: canProject(user, 'swap_capability', org, project),
        edit: canProject(user, 'edit_project', org, project),
        manage: canProject(user, 'manage_org', org, project),
        manage_budget: canProject(user, 'manage_budget', org, project),
        sync: canSync(user, org, project),
      },
      sync: this.options.mode === 'local' ? syncView(home, org, project) : null,
    };
  }

  private graph(user: Principal, org: string | null, project: string, feature: string): unknown {
    needProject(user, 'read', org, project);
    const entry = findProjectEntry(org, project, this.home);
    if (entry && isSynced(this.home, org, entry, this.server)) {
      // A synced project: the graph from what the laptops sent.
      const f = syncedFeatures(this.home, syncKey(org, project)).find((x) => x.slug === feature);
      if (!f) throw new HttpError(404, `no feature ${feature}`);
      return syncedGraph(this.home, org ? loadCompany(org, this.home) : loadScope(null, this.home, entry.name), org, project, f);
    }
    const ctx = projectContext(this.home, org, project, this.server);
    if (!listFeatures(ctx.project.root).includes(feature)) throw new HttpError(404, `no feature ${feature}`);
    return buildGraph(ctx, feature);
  }

  // The flow the agents follow where the repo has its own: deir, repo or merge (the human's choice).
  private flows(user: Principal, org: string | null, project: string, raw: unknown): unknown {
    needProject(user, 'manage_org', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    const body = asRecord(raw);
    const flow = asString(body.flow);
    const mode = asString(body.mode);
    if ((flow !== 'feature' && flow !== 'fix') || (mode !== 'deir' && mode !== 'repo' && mode !== 'merge')) throw new HttpError(400, 'flow (feature|fix) and mode (deir|repo|merge) are required');
    saveProject({ ...ctx.project, flows: { ...(ctx.project.flows ?? {}), [flow]: mode } });
    this.options.onProjectChanged?.(ctx.project.root);
    return { ok: true, flow, mode };
  }

  // Local mode, a project's owners and admins: send this project to the linked server, or keep it on this laptop.
  // Off holds what waits and what comes next; on again sends the held rows (each item once, by its key).
  // share_text: whether its features' criteria and plan text go up too (off by default).
  private sync(user: Principal, org: string | null, project: string, raw: unknown): unknown {
    if ((org !== null && !SAFE_ID.test(org)) || !SAFE_PROJECT_ID.test(project)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    needProject(user, 'read', org, project);
    if (!canSync(user, org, project)) throw new HttpError(403, `not allowed: only the project's owners and admins change sync of ${projectLabel(org, project)}`);
    if (this.options.mode !== 'local') throw new HttpError(409, 'sync is set on the laptop that sends the project', undefined, undefined, 'local_mode_only');
    if (!findProjectEntry(org, project, this.home)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    const body = asRecord(raw);
    const { on, share_text: shareText } = body;
    if ((on !== undefined && typeof on !== 'boolean') || (shareText !== undefined && typeof shareText !== 'boolean') || (on === undefined && shareText === undefined)) {
      throw new HttpError(400, 'on and share_text (true or false): at least one is required');
    }
    if (typeof on === 'boolean') setProjectSync({ org, id: project }, on, this.home);
    if (typeof shareText === 'boolean') setProjectTextSharing({ org, id: project }, shareText, this.home);
    return syncView(this.home, org, project);
  }

  // A feature's preview link (a deploy preview, a local URL); empty clears it.
  private preview(user: Principal, org: string | null, project: string, feature: string, raw: unknown): unknown {
    needProject(user, 'manage_org', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    if (!listFeatures(ctx.project.root).includes(feature)) throw new HttpError(404, `no feature ${feature}`);
    const url = asString(asRecord(raw).url).trim();
    if (url && !/^https?:\/\/[^\s]+$/.test(url)) throw new HttpError(400, 'url must start with http:// or https://');
    const s = updateFeature(ctx.project.root, feature, (f) => {
      if (url) f.preview_url = url;
      else delete f.preview_url;
    });
    return { ok: true, preview_url: s.preview_url ?? null };
  }
}
