// Organizations and projects: the list of organizations, one organization, creating one, the workspace
// summary, the projects the person can read, registering a project, and the stack catalog.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  allAgents, allScopes, asRecord, asString, budgetReport, can, canProject, companyExists, createOrganization, departmentView, describeBudget, findProjectEntry, gitOwnerOf,
  LAYER_LABELS, LAYERS, listApprovals, listCompanies, listProjects, loadCompany, loadStacks, newOrganizationProblems, parseProjectPath,
  parseProjectSpec, projectEntryOf, registerProject, roleIn, roleInProject, searchStacks, stackSkills,
  type Layer, type Principal, type ProjectEntry, type StackDef,
} from '@deir/core';
import { allContexts, canCtx, need, projectLabel } from '../../common/access.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** One stack of the catalog as the office shows it. */
function stackView(st: StackDef): Record<string, unknown> {
  const { detect: _detect, layer: _layer, label: _label, aliases: _aliases, icon: _icon, popular: _popular, ...info } = st.raw;
  return {
    id: st.id,
    label: st.label,
    aliases: st.aliases,
    icon: st.icon,
    popular: st.popular,
    layer: st.layer,
    ...info,
    detectable: st.detect !== null,
    skills_from: stackSkills(st.id).from,
    ...(st.alwaysWith ? { always_with: st.alwaysWith } : {}),
  };
}

const yes = (v: string | undefined): boolean => ['1', 'true', 'yes'].includes((v ?? '').toLowerCase());

@Controller('api')
export class OrganizationsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  /** A project row: its organization (null when standalone) and the caller's role on it. */
  private projectRow(user: Principal, org: string | null, p: ProjectEntry): Record<string, unknown> {
    return { ...p, org, org_name: org ? loadCompany(org, this.home).name : null, role: roleInProject(user, org, p.id) };
  }

  // The stack catalog (data/stacks.yaml), grouped by layer, for choosing a project's stack. ?q= searches
  // labels, aliases and ids (case and punctuation ignored); ?layer= and ?popular=1 narrow it.
  @Get('stacks')
  stacks(@Query('q') rawQ?: string, @Query('layer') rawLayer?: string, @Query('popular') rawPopular?: string): unknown {
    const q = (rawQ ?? '').trim();
    const layer = rawLayer ?? '';
    if (layer && !(LAYERS as readonly string[]).includes(layer)) throw new HttpError(400, `layer must be one of ${LAYERS.join(', ')}`);
    const popular = yes(rawPopular);
    const found = searchStacks(q, { ...(layer ? { layer: layer as Layer } : {}), popular });
    const layers = LAYERS.filter((l) => !layer || l === layer)
      .map((l) => ({ layer: l, label: LAYER_LABELS[l], stacks: found.filter((st) => st.layer === l).map(stackView) }))
      .filter((g) => !(q || popular) || g.stacks.length);
    return {
      count: found.length,
      total: loadStacks().size,
      ...(q ? { q, results: found.map((st) => ({ id: st.id, label: st.label, icon: st.icon, layer: st.layer, popular: st.popular })) } : {}),
      layers,
    };
  }

  // Every project the person can read, with its organization or null (standalone). ?org=<id> or ?org=none filters.
  @Get('projects')
  projects(@User() user: Principal, @Query('org') only?: string): unknown {
    const scopes = allScopes(this.home, listCompanies(this.home)).filter((org) => only === undefined || (only === 'none' ? org === null : org === only));
    return {
      projects: scopes.flatMap((org) => listProjects(org, this.home).filter((p) => canProject(user, 'read', org, p.id)).map((p) => this.projectRow(user, org, p))),
    };
  }

  // Register a project: in an organization (its owner) or standalone, with org null or left out (the
  // workspace owner). Like a workspace file: no network calls, no cloning; "deir init" in the clone later.
  @Post('projects')
  @HttpCode(201)
  addProject(@User() user: Principal, @Body() raw: unknown): unknown {
    const home = this.home;
    const body = asRecord(raw);
    const org = body.org === undefined || body.org === null || body.org === '' ? null : asString(body.org);
    if (body.org !== undefined && body.org !== null && typeof body.org !== 'string') throw new HttpError(400, 'org must be an organization id, or null for a standalone project');
    if (org) need(user, 'manage_org', org);
    else if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner adds standalone projects');
    if (org && !companyExists(org, home)) throw new HttpError(404, `no company ${org}`);
    const repo = { ...asRecord(body.repo), ...(typeof body.path === 'string' ? { path: body.path } : {}), ...(typeof body.url === 'string' ? { url: body.url } : {}) };
    if (typeof repo.path === 'string' && repo.path && parseProjectPath(repo.path).style === 'relative') {
      throw new HttpError(400, 'repo.path must be absolute (Windows, WSL, macOS or Linux form)');
    }
    const problems: string[] = [];
    const spec = parseProjectSpec({ ...body, repo }, 'project', process.cwd(), problems);
    if (problems.length) throw new HttpError(400, problems.join('; '));
    if (findProjectEntry(org, spec.id, home)) throw new HttpError(409, `${projectLabel(org, spec.id)} already exists`);
    registerProject(org, projectEntryOf(spec), home);
    const entry = findProjectEntry(org, spec.id, home);
    return { project: entry ? this.projectRow(user, org, entry) : null };
  }

  // A summary of the whole workspace for the home page: organizations, projects by state, pending approvals, spend today.
  @Get('workspace')
  workspace(@User() user: Principal): unknown {
    const home = this.home;
    const orgs = listCompanies(home);
    const projects = allScopes(home, orgs).flatMap((org) => listProjects(org, home).filter((p) => canProject(user, 'read', org, p.id)).map((p) => ({ org, p })));
    const byStatus: Record<string, number> = { active: 0, planned: 0, new: 0 };
    for (const { p } of projects) byStatus[p.status ?? 'active'] = (byStatus[p.status ?? 'active'] ?? 0) + 1;
    const readable = allContexts(home, this.options.mode === 'server').filter((ctx) => canCtx(user, 'read', ctx));
    const pending = readable.reduce((n, ctx) => n + listApprovals(ctx.project.root, { status: 'pending' }).length, 0);
    const spend = budgetReport(home).filter((r) => canProject(user, 'read', r.company || null, r.project));
    return {
      mode: this.options.mode,
      user: { id: user.id, name: user.name, workspaceOwner: user.workspaceOwner },
      organizations: orgs.filter((id) => can(user, 'read', id)).map((id) => ({
        id,
        name: loadCompany(id, home).name,
        role: roleIn(user, id),
        projects: projects.filter((x) => x.org === id).length,
      })),
      projects: {
        total: projects.length,
        standalone: projects.filter((x) => x.org === null).length,
        in_organizations: projects.filter((x) => x.org !== null).length,
        by_status: byStatus,
        cloned: projects.filter((x) => x.p.cloned).length,
        not_cloned: projects.filter((x) => !x.p.cloned).length,
      },
      approvals: { pending },
      spend_today_usd: Math.round(spend.reduce((n, r) => n + r.usd, 0) * 10000) / 10000,
      stacks: { catalog: loadStacks().size },
    };
  }

  @Get('companies')
  companies(@User() user: Principal): unknown {
    const home = this.home;
    return listCompanies(home).filter((id) => can(user, 'read', id)).map((id) => {
      const co = loadCompany(id, home);
      return { id, name: co.name, template: co.template, role: roleIn(user, id), agents: allAgents(co).length, projects: listProjects(id, home) };
    });
  }

  @Get('companies/:org')
  company(@User() user: Principal, @Param('org') org: string): unknown {
    const home = this.home;
    need(user, 'read', org);
    if (!companyExists(org, home)) throw new HttpError(404, `no company ${org}`);
    const co = loadCompany(org, home);
    return {
      id: co.id,
      name: co.name,
      template: co.template,
      role: roleIn(user, org),
      approvers: co.approvers,
      budget: { ...co.budget, summary: describeBudget(co.budget), ...(co.budgetLegacy ? { legacy_keys_ignored: true } : {}) },
      departments: co.departments.map((d) => ({
        ...departmentView(d),
        agents: d.agents.map((a) => ({ role: a.role, name: a.name, slug: a.slug, tier: a.tier, runtime: a.runtime, enabled: a.enabled, perRelease: a.perRelease, description: a.description })),
      })),
      projects: listProjects(org, home),
    };
  }

  // Create an organization: the workspace owner only. Budget left out = unlimited.
  @Post('companies')
  @HttpCode(201)
  createCompany(@User() user: Principal, @Body() raw: unknown): unknown {
    const home = this.home;
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner creates organizations');
    const body = asRecord(raw);
    const problems = newOrganizationProblems(body, home);
    if (problems.length) throw new HttpError(problems.some((p) => p.includes('already exists')) ? 409 : 400, problems.join('; '));
    const org = createOrganization(body, home);
    const co = loadCompany(org.id, home);
    return { id: co.id, name: co.name, template: co.template, git_owner: gitOwnerOf(org.id, home), budget: co.budget, summary: describeBudget(co.budget) };
  }
}
