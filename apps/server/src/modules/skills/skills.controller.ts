// Skills and capabilities: the skills registry (every readable project's capabilities, skill by skill with
// the lock, who uses them, pending swaps), skill discovery (the allowed sources, proposals and decisions on
// them), and for one project (both scopes) its capabilities, swapping a capability's skills and adding one,
// the project page's Skills card (what each agent loads from the start, what waits to be installed) and its
// optional skill switches, and installing skills from the dashboard (in place, or on a branch with a pull
// request). A swap or an added skill waits for a "skill" approval.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import {
  abandonBranchInstall, acceptProposal, addCapabilitySkill, addSource, allAgents, asArray, asRecord, asString, canDecideOn, capabilityOn, discoverSkills, finishBranchInstall, installedSkillPaths, installOnBranch,
  installPlan, installSkills, installStatus, listApprovals, missingStackTools, listSources, loadCapabilities, MAX_PRELOADED_SKILLS, orgOf, parseBinding, parseGithubSource, parseSkillRef, preloadPlan, preloadSource,
  readGitExclude, readInstalled, readLock, readProposals, readRepoSkills, readSkillsPr, rejectProposal, removeSource, resolveAll, resolveCapability, setOptionalCapability,
  startBranchInstall, installProblem, readInstallProblems, setSkillDeclined, type InstallProblem, branchInstallBlock, branchBlockMessage, swapCapability, updateGitExclude, usedByProject, verifyCapabilities, verifyInstalled, writeSkillsPr, type BranchWork, type Principal,
} from '@deir/core';
import { allContexts, canCtx, needProject, projectContext, projectLabel } from '../../common/access.js';
import { busyProjects } from '../../common/busy-projects.js';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { User, type DeirRequest } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

const ORG = 'companies/:org/projects/:project';
const ONE = 'projects/:project';

/** One install started from the dashboard, polled until it is done. */
interface InstallJob {
  id: string;
  key: string;
  mode: 'local' | 'branch';
  ids: string[];
  total: number;
  done: number;
  /** The skill being installed now. */
  current: string | null;
  status: 'running' | 'done' | 'failed';
  /** Skill folders installed (or already there). */
  installed: string[];
  /** Items that did not install, with why. */
  problems: ({ id: string } & InstallProblem)[];
  branch: string | null;
  /** The branch reached the remote. */
  pushed: boolean;
  pr_url: string | null;
  compare_url: string | null;
  message: string | null;
  started_at: string;
}

/** Installs by job id; the last one per project stays readable after it ends. */
const JOBS = new Map<string, InstallJob>();


@Controller('api')
export class SkillsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  /** Installs started from the dashboard or a phone (one map for both listeners of this process). */
  private readonly jobs = JOBS;

  private get home(): string {
    return this.options.home;
  }

  // Skills registry: the capabilities of every initialized project the person can read, skill by skill
  // with the lock (pinned ref, hash, scan, review), who uses each capability, and pending swaps.
  @Get('skills')
  registry(@User() user: Principal): unknown {
    const home = this.home;
    const projects = allContexts(home, this.options.mode === 'server')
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
          can_decide: canDecideOn(user, 'skill', orgOf(ctx.company), ctx.project.id),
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
              pending: pending.filter((a) => a.ref === r.id).map((a) => ({ ...a, canDecide: canDecideOn(user, a.kind, orgOf(ctx.company), ctx.project.id) })),
            };
          }),
          pending: pending.map((a) => ({ ...a, canDecide: canDecideOn(user, a.kind, orgOf(ctx.company), ctx.project.id) })),
        };
      });
    return { projects };
  }

  // Skill discovery: the allowlist of sources, the proposals found in public registries, and the human's
  // decisions on them. Searching needs the swap right on the project; allowing a source is the workspace
  // owner's; accepting a proposal adds the skill as pending behind a "skill" approval.
  @Get('skills/discovery')
  discovery(@User() user: Principal): unknown {
    const readable = new Set(allContexts(this.home, this.options.mode === 'server').filter((ctx) => canCtx(user, 'read', ctx)).map((ctx) => projectLabel(orgOf(ctx.company), ctx.project.id)));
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

  @Post(`${ORG}/skills/decline`)
  @HttpCode(200)
  orgDecline(@User() user: Principal, @Req() req: DeirRequest, @Param('org') org: string, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.decline(user, req, org, project, body);
  }
  @Post(`${ONE}/skills/decline`)
  @HttpCode(200)
  oneDecline(@User() user: Principal, @Req() req: DeirRequest, @Query('org') org: string | undefined, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.decline(user, req, org || null, project, body);
  }

  @Post(`${ORG}/skills/install`)
  @HttpCode(202)
  orgInstall(@User() user: Principal, @Req() req: DeirRequest, @Param('org') org: string, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.startInstall(user, req, org, project, body);
  }
  @Post(`${ONE}/skills/install`)
  @HttpCode(202)
  oneInstall(@User() user: Principal, @Req() req: DeirRequest, @Query('org') org: string | undefined, @Param('project') project: string, @Body() body: unknown): unknown {
    return this.startInstall(user, req, org || null, project, body);
  }

  @Get(`${ORG}/skills/install/:job`)
  orgInstallJob(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('job') job: string): unknown {
    return this.installJob(user, org, project, job);
  }
  @Get(`${ONE}/skills/install/:job`)
  oneInstallJob(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('job') job: string): unknown {
    return this.installJob(user, org || null, project, job);
  }

  /** The project a discovery request names ({ org, project }), after the swap check. */
  private discoveryTarget(user: Principal, raw: unknown) {
    const body = asRecord(raw);
    const org = body.org === null || body.org === undefined || body.org === '' ? null : asString(body.org);
    const project = asString(body.project);
    if (!project) throw new HttpError(400, 'project is required');
    needProject(user, 'swap_capability', org, project);
    return { body, ctx: projectContext(this.home, org, project, this.options.mode === 'server') };
  }

  private capabilities(user: Principal, org: string | null, project: string): unknown {
    needProject(user, 'read', org, project);
    const ctx = projectContext(this.home, org, project, this.options.mode === 'server');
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
    const ctx = projectContext(this.home, org, project, this.options.mode === 'server');
    const src = preloadSource(ctx);
    const installed = src.installed ?? [];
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
          department_colour: d.colour,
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
      install: this.installCard(user, req, ctx, org, project, enabled),
      installed_count: installed.reduce((n, r) => n + r.skills.length, 0),
      last_installed_at: times.at(-1) ?? null,
      max_per_agent: MAX_PRELOADED_SKILLS,
      agents,
      optional,
      // Switching changes what the agents load: the owner or an admin, at this computer (never from a phone).
      can_switch: canCtx(user, 'swap_capability', ctx) && !req.phone,
    };
  }

  // What the install panel lists: every skill Deir can fetch for this project, new, to update, installed, or
  // waiting in an open pull request; who uses it; how it may be saved; and an install still running.
  private installCard(user: Principal, req: DeirRequest, ctx: ReturnType<typeof projectContext>, org: string | null, project: string, enabled: ReturnType<typeof allAgents>) {
    const items = installStatus(ctx.project, ctx.company, this.home);
    let pr = readSkillsPr(this.home, org, project);
    if (pr && pr.ids.every((id) => items.find((i) => i.id === id)?.status === 'installed')) {
      writeSkillsPr(this.home, org, project, null);
      pr = null;
    }
    const roles = new Map<string, { department: string; index: number; colour?: string }>();
    ctx.company.departments.forEach((d, index) => d.agents.forEach((a) => roles.set(a.role, { department: d.id, index, colour: d.colour })));
    const block = branchInstallBlock(ctx.project);
    const branchOk = !block;
    const problems = readInstallProblems(this.home, org, project);
    const modes: ('branch' | 'local')[] = branchOk ? ['branch', 'local'] : ['local'];
    const running = [...this.jobs.values()].find((j) => j.key === projectLabel(org, project) && j.status === 'running') ?? null;
    return {
      items: items.map((i) => {
        const gh = parseGithubSource(i.source);
        const inPr = pr?.ids.includes(i.id) && i.status !== 'installed';
        return {
          id: i.id,
          names: i.names,
          capabilities: i.capabilities,
          source: gh ? `${gh.owner}/${gh.repo}` : i.source,
          ref: i.ref ? i.ref.slice(0, 7) : null,
          status: inPr ? ('in-pr' as const) : i.status,
          // Why it did not install the last time (the scan stopped it, or its package makes it).
          problem: inPr ? null : (problems[i.id] ?? null),
          agents: enabled
            .filter((a) => a.capabilities.some((c) => i.capabilities.includes(c)))
            .map((a) => ({ role: a.role, name: a.name, department: roles.get(a.role)?.department ?? '', department_index: roles.get(a.role)?.index ?? 0, department_colour: roles.get(a.role)?.colour })),
        };
      }),
      pr: pr ? { url: pr.url, branch: pr.branch } : null,
      modes,
      // A phone saves on a branch only: an install in place changes this computer's files unreviewed.
      phone_modes: req.phone ? modes.filter((m) => m === 'branch') : modes,
      git_exclude: !!ctx.project.git_exclude,
      // Why a branch and pull request is not offered (no commit yet, no branch, no origin, or git_exclude).
      branch_block: block,
      // Tools the stack expects that the project lacks (Laravel without Laravel Boost): their skills come with them.
      missing_tools: missingStackTools(ctx.project.root, ctx.project.stack).map((m) => ({
        ...m,
        skills: items
          .filter((i) => i.status !== 'installed' && sourceIs(i.source, m.source))
          .flatMap((i) => i.names).length,
      })),
      can_install: canCtx(user, 'swap_capability', ctx) && (!req.phone || branchOk),
      running: running ? this.jobView(running) : null,
    };
  }

  private jobView(j: InstallJob) {
    const { key: _key, ...view } = j;
    return view;
  }

  private startInstall(user: Principal, req: DeirRequest, org: string | null, project: string, raw: unknown): unknown {
    needProject(user, 'swap_capability', org, project);
    const ctx = projectContext(this.home, org, project, this.options.mode === 'server');
    const body = asRecord(raw);
    const mode = asString(body.mode);
    if (mode !== 'local' && mode !== 'branch') throw new HttpError(400, 'mode is "branch" or "local"');
    if (req.phone && mode !== 'branch') throw new HttpError(403, 'not allowed from a phone: install in place at the computer, or on a branch');
    const block = mode === 'branch' ? branchInstallBlock(ctx.project) : null;
    if (block) throw new HttpError(400, branchBlockMessage(block));
    // Skills the scan stopped that the person read and allows: a human decision, at the computer only.
    const allow = [...new Set(asArray(body.allow_flagged).map((n) => asString(n)).filter(Boolean))];
    if (allow.length && req.phone) throw new HttpError(403, 'not allowed from a phone: allow a flagged skill at the computer');
    const known = new Map(installStatus(ctx.project, ctx.company, this.home).map((i) => [i.id, i]));
    const ids = [...new Set(asArray(body.ids).map((i) => asString(i)).filter(Boolean))];
    if (!ids.length) throw new HttpError(400, 'ids: choose at least one skill');
    const unknown = ids.filter((i) => !known.has(i));
    if (unknown.length) throw new HttpError(400, `not in this project's install plan: ${unknown.join(', ')}`);
    const key = projectLabel(org, project);
    if (busyProjects.has(key) || [...this.jobs.values()].some((j) => j.key === key && j.status === 'running')) throw new HttpError(409, 'an install is already running for this project');
    for (const [id, j] of this.jobs) if (j.key === key) this.jobs.delete(id);
    const job: InstallJob = {
      id: `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      key,
      mode,
      ids,
      total: ids.length,
      done: 0,
      current: null,
      status: 'running',
      installed: [],
      problems: [],
      branch: null,
      pushed: false,
      pr_url: null,
      compare_url: null,
      message: null,
      started_at: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    busyProjects.add(key);
    void this.runInstall(job, ctx, org, project, (id) => known.get(id)?.names.join(', ') ?? id, allow);
    return { job: this.jobView(job) };
  }

  private async runInstall(job: InstallJob, ctx: ReturnType<typeof projectContext>, org: string | null, project: string, label: (id: string) => string, allow: string[]): Promise<void> {
    const opts = { ...(this.options.skillsFetch ? { fetch: this.options.skillsFetch } : {}), ...(allow.length ? { allowFlagged: allow } : {}) };
    let work: BranchWork | null = null;
    try {
      if (job.mode === 'branch') {
        work = startBranchInstall(ctx.project, this.home);
        job.branch = work.branch;
      }
      for (const id of job.ids) {
        job.current = label(id);
        // Let the request that started this, and the polls, answer before the fetch holds the process.
        await new Promise((r) => setImmediate(r));
        const results = work ? installOnBranch(work, ctx.project, ctx.company, this.home, { ...opts, only: [id] }) : installSkills(ctx.project, ctx.company, this.home, { ...opts, only: [id] });
        for (const r of results) {
          job.installed.push(...r.installed.map((s) => s.name));
          const why = installProblem(r);
          if (why) job.problems.push({ id, ...why });
        }
        job.done++;
      }
      job.current = null;
      if (work) {
        // The branch carries the agent files too, so nothing is left to write once it is merged.
        const files = this.options.projectUpdates?.renderInto?.(ctx, work.worktree) ?? [];
        const done = finishBranchInstall(work, { skills: job.installed, files, ...(this.options.openPullRequest ? { open: this.options.openPullRequest } : {}) });
        work = null;
        job.pushed = done.pushed;
        job.pr_url = done.pr_url;
        job.compare_url = done.compare_url;
        job.message = done.message ?? null;
        if (!done.committed) job.branch = null;
        const url = done.pr_url ?? done.compare_url;
        if (url && done.pushed) writeSkillsPr(this.home, org, project, { ids: job.ids, url, branch: done.branch, at: new Date().toISOString() });
      } else if (ctx.project.git_exclude) {
        // A team repo keeps Deir's files out of git: the copied skills join the block in .git/info/exclude.
        updateGitExclude(ctx.project.root, [...readGitExclude(ctx.project.root), ...installedSkillPaths(ctx.project.root)]);
      }
      job.status = job.installed.length || !job.problems.length ? 'done' : 'failed';
    } catch (e) {
      job.status = 'failed';
      job.current = null;
      job.message = messageOf(e);
      if (job.mode === 'branch') {
        // What was downloaded went with the branch: none of it is in the project.
        job.installed = [];
        job.done = 0;
        job.branch = null;
      }
      if (work) abandonBranchInstall(work);
    } finally {
      busyProjects.delete(job.key);
    }
    this.options.onProjectChanged?.(ctx.project.root);
  }

  private installJob(user: Principal, org: string | null, project: string, id: string): unknown {
    needProject(user, 'read', org, project);
    const job = this.jobs.get(id);
    if (!job || job.key !== projectLabel(org, project)) throw new HttpError(404, 'no such install');
    return { job: this.jobView(job) };
  }

  // "I don't want it": remembered for the project, and taken back the same way.
  private decline(user: Principal, req: DeirRequest, org: string | null, project: string, raw: unknown): unknown {
    needProject(user, 'swap_capability', org, project);
    if (req.phone) throw new HttpError(403, 'not allowed from a phone: refuse skills at the computer');
    const body = asRecord(raw);
    const names = asArray(body.names).map((n) => asString(n)).filter(Boolean);
    if (!names.length || typeof body.declined !== 'boolean') throw new HttpError(400, 'names and declined (true or false) are required');
    const ctx = projectContext(this.home, org, project, this.options.mode === 'server');
    try {
      setSkillDeclined(ctx, names, body.declined);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
    this.options.onProjectChanged?.(ctx.project.root);
    return { ok: true, declined: ctx.project.skills_declined ?? [] };
  }

  private setOptional(user: Principal, req: DeirRequest, org: string | null, project: string, cap: string, raw: unknown): unknown {
    needProject(user, 'swap_capability', org, project);
    if (req.phone) throw new HttpError(403, 'not allowed from a phone: switch optional skills at the computer');
    const body = asRecord(raw);
    if (typeof body.on !== 'boolean') throw new HttpError(400, 'on (true or false) is required');
    const ctx = projectContext(this.home, org, project, this.options.mode === 'server');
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
    const ctx = projectContext(this.home, org, project, this.options.mode === 'server');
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
    const ctx = projectContext(this.home, org, project, this.options.mode === 'server');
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

/** Whether a skill source is the GitHub repo owner/repo (case ignored). */
function sourceIs(source: string, ownerRepo: string): boolean {
  const gh = parseGithubSource(source);
  return !!gh && `${gh.owner}/${gh.repo}`.toLowerCase() === ownerRepo.toLowerCase();
}
