// Skills and capabilities: the skills registry (every readable project's capabilities, skill by skill with
// the lock, who uses them, pending swaps), skill discovery (the allowed sources, proposals and decisions on
// them), and for one project (both scopes) its capabilities, swapping a capability's skills and adding one,
// the project page's Skills card (what each agent loads from the start) and its optional skill switches.
// A swap or an added skill waits for a "skill" approval.
import fs from 'node:fs';
import path from 'node:path';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import {
  acceptProposal, addCapabilitySkill, addSource, allAgents, asArray, asRecord, asString, capabilityOn, discoverSkills, installPlan, listApprovals, listSources,
  loadCapabilities, MAX_PRELOADED_SKILLS, orgOf, parseBinding, parseGithubSource, parseSkillRef, preloadPlan, readInstalled, readLock, readProposals, readRepoSkills, rejectProposal,
  removeSource, resolveAll, resolveCapability, setOptionalCapability, swapCapability, usedByProject, verifyCapabilities, verifyInstalled, type Principal,
} from '@deir/core';
import { allContexts, canCtx, needProject, projectContext, projectLabel } from '../../common/access.js';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { User, type DeirRequest } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

const ORG = 'companies/:org/projects/:project';
const ONE = 'projects/:project';

@Controller('api')
export class SkillsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  // Skills registry: the capabilities of every initialized project the person can read, skill by skill
  // with the lock (pinned ref, hash, scan, review), who uses each capability, and pending swaps.
  @Get('skills')
  registry(@User() user: Principal): unknown {
    const home = this.home;
    const projects = allContexts(home)
      .filter((ctx) => canCtx(user, 'read', ctx))
      .map((ctx) => {
        const lock = readLock(ctx.project.root);
        const defs = loadCapabilities(ctx.project, ctx.company, home);
        const agents = allAgents(ctx.company).filter((a) => a.enabled);
        const pending = listApprovals(ctx.project.root, { status: 'pending' }).filter((a) => a.kind === 'skill');
        return {
          org: orgOf(ctx.company),
          org_name: ctx.company.standalone ? null : ctx.company.name,
          project: ctx.project.id,
          name: ctx.project.name,
          can_swap: canCtx(user, 'swap_capability', ctx),
          can_decide: canCtx(user, 'decide_approval', ctx),
          verify: verifyCapabilities(ctx.project, ctx.company, home),
          repo: (() => {
            const scan = readRepoSkills(ctx.project.root);
            return { skills: scan.skills, covers: scan.covers, tools: scan.tools, skill_sources: ctx.project.skill_sources ?? {} };
          })(),
          installed: (() => {
            const check = verifyInstalled(ctx.project.root);
            const done = readInstalled(ctx.project.root);
            const plan = installPlan(ctx.project, ctx.company, home);
            return { ...check, sources_planned: plan.filter((i) => i.kind === 'github').length, sources_installed: plan.filter((i) => done[i.id]).length, manual: plan.filter((i) => i.kind === 'manual').map((i) => i.source || i.skill) };
          })(),
          capabilities: resolveAll(ctx.project, ctx.company, home).map((r) => {
            const entry = lock.capabilities[r.id];
            return {
              id: r.id,
              description: defs.get(r.id)?.description ?? '',
              via: r.via,
              review: entry?.review ?? 'unlocked',
              skills: r.binding.skills.map((m) => {
                const locked = entry?.skills.find((o) => (o.source ?? '') === (m.source ?? '') && o.skill === m.skill);
                return { ...m, ...(locked ? { sha256: locked.sha256, hash_of: locked.hash_of, scan: locked.scan, review: locked.review, approval_id: locked.approval_id ?? null, locked_at: locked.locked_at } : { review: 'unlocked' }) };
              }),
              used_by: agents.filter((a) => a.capabilities.includes(r.id)).map((a) => ({ role: a.role, name: a.name })),
              pending: pending.filter((a) => a.ref === r.id).map((a) => ({ ...a, canDecide: canCtx(user, 'decide_approval', ctx) })),
            };
          }),
          pending: pending.map((a) => ({ ...a, canDecide: canCtx(user, 'decide_approval', ctx) })),
        };
      });
    return { projects };
  }

  // Skill discovery: the allowlist of sources, the proposals found in public registries, and the human's
  // decisions on them. Searching needs the swap right on the project; allowing a source is the workspace
  // owner's; accepting a proposal adds the skill as pending behind a "skill" approval.
  @Get('skills/discovery')
  discovery(@User() user: Principal): unknown {
    const readable = new Set(allContexts(this.home).filter((ctx) => canCtx(user, 'read', ctx)).map((ctx) => projectLabel(orgOf(ctx.company), ctx.project.id)));
    return {
      sources: listSources(this.home),
      can_manage_sources: user.workspaceOwner,
      proposals: readProposals(this.home).filter((p) => p.projects.some((x) => readable.has(x))),
    };
  }

  @Post('skills/discover')
  @HttpCode(200)
  async discover(@User() user: Principal, @Body() raw: unknown): Promise<unknown> {
    const { body, ctx } = this.discoveryTarget(user, raw);
    const queries = asArray(body.queries).map((q) => asString(q)).filter(Boolean);
    return discoverSkills(ctx.project, ctx.company, this.home, { ...usedByProject(ctx.project, ctx.company, this.home), ...(queries.length ? { queries } : {}) });
  }

  @Post('skills/proposals/:id/accept')
  @HttpCode(200)
  accept(@User() user: Principal, @Param('id') id: string, @Body() raw: unknown): unknown {
    const { body, ctx } = this.discoveryTarget(user, raw);
    const capability = asString(body.capability);
    const skill = asString(body.skill);
    if (!capability || !skill) throw new HttpError(400, 'capability and skill are required');
    try {
      const ref = asString(body.ref);
      return acceptProposal(ctx.project, ctx.company, this.home, id, capability, skill, { actor: `human:dashboard:${user.id}`, ...(ref ? { ref } : {}) });
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
  }

  @Post('skills/proposals/:id/reject')
  @HttpCode(200)
  reject(@User() user: Principal, @Param('id') id: string): unknown {
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner rejects proposals');
    try {
      return rejectProposal(this.home, id);
    } catch (e) {
      throw new HttpError(404, messageOf(e));
    }
  }

  @Post('skills/sources')
  @HttpCode(200)
  allowSource(@User() user: Principal, @Body() raw: unknown): unknown {
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner allows skill sources');
    const body = asRecord(raw);
    try {
      return addSource(this.home, asString(body.url), asString(body.note) || undefined);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
  }

  @Delete('skills/sources')
  @HttpCode(200)
  dropSource(@User() user: Principal, @Query('url') url?: string): unknown {
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner changes skill sources');
    return { removed: removeSource(this.home, url ?? '') };
  }

  // ---- One project's capabilities, both scopes ----

  @Get(`${ORG}/capabilities`)
  orgCapabilities(@User() user: Principal, @Param('org') org: string, @Param('project') project: string): unknown {
    return this.capabilities(user, org, project);
  }
  @Get(`${ONE}/capabilities`)
  oneCapabilities(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string): unknown {
    return this.capabilities(user, org || null, project);
  }

  @Post(`${ORG}/capabilities/:cap/swap`)
  @HttpCode(200)
  orgSwap(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('cap') cap: string, @Body() body: unknown): unknown {
    return this.swap(user, org, project, cap, body);
  }
  @Post(`${ONE}/capabilities/:cap/swap`)
  @HttpCode(200)
  oneSwap(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('cap') cap: string, @Body() body: unknown): unknown {
    return this.swap(user, org || null, project, cap, body);
  }

  @Post(`${ORG}/capabilities/:cap/skills`)
  @HttpCode(200)
  orgAddSkill(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('cap') cap: string, @Body() body: unknown): unknown {
    return this.addSkill(user, org, project, cap, body);
  }
  @Post(`${ONE}/capabilities/:cap/skills`)
  @HttpCode(200)
  oneAddSkill(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('cap') cap: string, @Body() body: unknown): unknown {
    return this.addSkill(user, org || null, project, cap, body);
  }

  @Get(`${ORG}/skills`)
  orgSkillsCard(@User() user: Principal, @Req() req: DeirRequest, @Param('org') org: string, @Param('project') project: string): unknown {
    return this.skillsCard(user, req, org, project);
  }
  @Get(`${ONE}/skills`)
  oneSkillsCard(@User() user: Principal, @Req() req: DeirRequest, @Query('org') org: string | undefined, @Param('project') project: string): unknown {
    return this.skillsCard(user, req, org || null, project);
  }

  @Post(`${ORG}/optional-skills/:cap`)
  @HttpCode(200)
  orgOptional(@User() user: Principal, @Req() req: DeirRequest, @Param('org') org: string, @Param('project') project: string, @Param('cap') cap: string, @Body() body: unknown): unknown {
    return this.setOptional(user, req, org, project, cap, body);
  }
  @Post(`${ONE}/optional-skills/:cap`)
  @HttpCode(200)
  oneOptional(@User() user: Principal, @Req() req: DeirRequest, @Query('org') org: string | undefined, @Param('project') project: string, @Param('cap') cap: string, @Body() body: unknown): unknown {
    return this.setOptional(user, req, org || null, project, cap, body);
  }

  /** The project a discovery request names ({ org, project }), after the swap check. */
  private discoveryTarget(user: Principal, raw: unknown) {
    const body = asRecord(raw);
    const org = body.org === null || body.org === undefined || body.org === '' ? null : asString(body.org);
    const project = asString(body.project);
    if (!project) throw new HttpError(400, 'project is required');
    needProject(user, 'swap_capability', org, project);
    return { body, ctx: projectContext(this.home, org, project) };
  }

  private capabilities(user: Principal, org: string | null, project: string): unknown {
    needProject(user, 'read', org, project);
    const ctx = projectContext(this.home, org, project);
    return {
      defined: [...loadCapabilities(ctx.project, ctx.company, this.home).values()],
      resolved: resolveAll(ctx.project, ctx.company, this.home),
      lock: readLock(ctx.project.root),
      verify: verifyCapabilities(ctx.project, ctx.company, this.home),
    };
  }

  // The Skills card: per enabled agent the skills it loads from the start (the renderer's choice, with the ones
  // that load once installed), how many skills are installed, and the optional capabilities with their switch.
  private skillsCard(user: Principal, req: DeirRequest, org: string | null, project: string): unknown {
    needProject(user, 'read', org, project);
    const ctx = projectContext(this.home, org, project);
    const root = ctx.project.root;
    const installed = Object.values(readInstalled(root)).map((r) => ({ ...r, skills: r.skills.filter((s) => fs.existsSync(path.join(root, ...s.path.split('/'), 'SKILL.md'))) }));
    const capabilities = resolveAll(ctx.project, ctx.company, this.home);
    const src = { project: ctx.project, capabilities, lock: readLock(root), repo: readRepoSkills(root), installed };
    const sourceLabel = (source?: string) => {
      if (!source) return null;
      const gh = parseGithubSource(source);
      return gh ? `${gh.owner}/${gh.repo}` : source;
    };
    const times = installed.filter((r) => r.skills.length).map((r) => r.installed_at).filter(Boolean).sort();
    const agents = ctx.company.departments.flatMap((d, index) =>
      d.agents
        .filter((a) => a.enabled)
        .map((a) => ({
          role: a.role,
          name: a.name,
          department: d.id,
          department_index: index,
          skills: preloadPlan(a, src, { pending: true }).map((e) => ({
            name: e.name,
            capability: e.capability,
            source: sourceLabel(e.source),
            ref: e.ref ? e.ref.slice(0, 7) : null,
            installed: e.ready,
          })),
        })),
    );
    const enabled = allAgents(ctx.company).filter((a) => a.enabled);
    const optional = [...loadCapabilities(ctx.project, ctx.company, this.home).values()]
      .filter((d) => d.optional)
      .map((d) => ({
        id: d.id,
        description: d.description,
        skills: resolveCapability(d, ctx.project.stack)?.binding.skills.map((m) => m.skill.split(':').pop() ?? m.skill) ?? [],
        on: capabilityOn(ctx.project, d),
        on_by_default: d.on_by_default === true,
        used_by: enabled.filter((a) => a.capabilities.includes(d.id)).map((a) => ({ role: a.role, name: a.name })),
      }));
    return {
      installed_count: installed.reduce((n, r) => n + r.skills.length, 0),
      last_installed_at: times.at(-1) ?? null,
      max_per_agent: MAX_PRELOADED_SKILLS,
      agents,
      optional,
      // Switching changes what the agents load: the owner or an admin, at this computer (never from a phone).
      can_switch: canCtx(user, 'swap_capability', ctx) && !req.phone,
    };
  }

  private setOptional(user: Principal, req: DeirRequest, org: string | null, project: string, cap: string, raw: unknown): unknown {
    needProject(user, 'swap_capability', org, project);
    if (req.phone) throw new HttpError(403, 'not allowed from a phone: switch optional skills at the computer');
    const body = asRecord(raw);
    if (typeof body.on !== 'boolean') throw new HttpError(400, 'on (true or false) is required');
    const ctx = projectContext(this.home, org, project);
    try {
      setOptionalCapability(ctx.project, ctx.company, this.home, cap, body.on);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
    this.options.onProjectChanged?.(ctx.project.root);
    return { ok: true, capability: cap, on: body.on };
  }

  private swap(user: Principal, org: string | null, project: string, cap: string, raw: unknown): unknown {
    needProject(user, 'swap_capability', org, project);
    const ctx = projectContext(this.home, org, project);
    const body = asRecord(raw);
    // One skill ({ skill, source, ref, path }) or several used together ({ skills: [...] }).
    const binding = parseBinding(Array.isArray(body.skills) ? { skills: asArray(body.skills) } : body);
    if (!binding) throw new HttpError(400, 'skill (or skills: [...]) is required');
    const stack = asString(body.stack);
    const description = asString(body.description);
    const member = asString(body.member);
    try {
      return swapCapability(ctx.project, ctx.company, this.home, cap, binding, {
        actor: `human:dashboard:${user.id}`,
        ...(stack ? { stack } : {}),
        ...(description ? { description } : {}),
        ...(member ? { member } : {}),
      });
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
  }

  // Add one skill to a capability's set; it waits for an approval like a swap.
  private addSkill(user: Principal, org: string | null, project: string, cap: string, raw: unknown): unknown {
    needProject(user, 'swap_capability', org, project);
    const ctx = projectContext(this.home, org, project);
    const body = asRecord(raw);
    const skill = parseSkillRef(body);
    if (!skill || !skill.source) throw new HttpError(400, 'skill and source are required (ref is recommended)');
    if (!skill.ref) skill.ref = 'to-pin';
    const stack = asString(body.stack);
    try {
      return addCapabilitySkill(ctx.project, ctx.company, this.home, cap, skill, { actor: `human:dashboard:${user.id}`, ...(stack ? { stack } : {}) });
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
  }
}
