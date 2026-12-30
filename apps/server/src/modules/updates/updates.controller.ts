// What is behind in the projects on this machine: agent files an update of Deir (or of the staff) would change,
// and skills that are not installed. GET /api/updates lists it for every project the person can read;
// POST /api/updates/apply { org, project, install, remove } brings one project up to date in one step: it copies
// what changes aside, installs the skills and removes the leftovers the person approved (item ids and names from the
// list; none when left out), and writes the agents once. POST /api/updates/both { org, project } reads the project's
// own skills and Deir's again in the areas that were set to Deir's only.
import fs from 'node:fs';
import path from 'node:path';
import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import {
  allAgents, allProjectRoots, allScopes, asRecord, asString, asStringList, backToBoth, canProject, catalogOnly, extraSkills, type ExtraSkill, saveProject, installStatus, listCompanies, loadContext, orgOf, parseGithubSource, missingSkills, type MissingSkillInfo, readSkillsPr, type Principal, type ProjectContext,
} from '@deir/core';
import { needProject, projectContext, projectLabel } from '../../common/access.js';
import { busyProjects } from '../../common/busy-projects.js';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { User, type DeirRequest } from '../../common/http/request.js';
import { openSessions } from '../../common/open-sessions.js';
import { hasSyncedData, syncKey } from '../../common/synced.js';
import { SERVER_OPTIONS, type ProjectFileChange, type ServerOptions } from '../../server-options.js';

/** How long one project's comparison is reused: Home asks on every visit and event. The Updates page compares again. */
const FRESH_MS = 5 * 60_000;

interface MissingSkill {
  id: string;
  names: string[];
  source: string;
  ref: string | null;
  update: boolean;
}

interface Behind {
  files: ProjectFileChange[];
  /** The files that change when the missing skills are installed in the same update. */
  files_after: ProjectFileChange[];
  /** Agents by name; an agent rendered for two runtimes counts once. */
  agents: { added: string[]; updated: string[]; removed: string[] };
  skills: MissingSkill[];
  /** Missing skills an install here would not add: the scan stopped them, their package makes them, or they wait in an open pull request. */
  skills_held: number;
  /** Every skill the agents would use and do not have, with the reason. */
  missing: MissingSkillInfo[];
  /** Skills Deir installed that nothing asks for any more. */
  extra: ExtraSkill[];
  /** Areas this project set to Deir's skills only. */
  catalog_only: string[];
  error: string | null;
}

interface Compared extends Behind {
  name: string;
  org_name: string | null;
}

@Controller('api/updates')
export class UpdatesController {
  private readonly seen = new Map<string, { at: number; stamp: number; compared: Compared }>();

  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  /** ?fresh=1 compares again now; ?counts=1 leaves the projects out, and so does a phone. */
  @Get()
  async list(@User() user: Principal, @Req() req: DeirRequest, @Query('fresh') fresh?: string, @Query('counts') counts?: string): Promise<unknown> {
    const home = this.options.home;
    const projects = [];
    for (const { org, entry } of allProjectRoots(home, allScopes(home, listCompanies(home)))) {
      if (!canProject(user, 'read', org, entry.id)) continue;
      if (this.options.mode === 'server' && hasSyncedData(home, syncKey(org, entry.id))) continue;
      const root = entry.local_path ?? entry.path;
      projects.push({
        org,
        id: entry.id,
        ...this.compare(root, org, entry.id, fresh === '1'),
        open_sessions: openSessions(root),
        can_update: !!this.options.projectUpdates && !req.phone && canProject(user, 'manage_org', org, entry.id),
        can_install: !req.phone && canProject(user, 'swap_capability', org, entry.id),
      });
      // Many projects take a while to compare: let other requests answer in between.
      await new Promise((r) => setImmediate(r));
    }
    return {
      counts: { projects: projects.length, outdated: projects.filter((p) => p.files.length).length, missing_skills: projects.filter((p) => p.skills.length).length },
      ...(counts === '1' || req.phone ? {} : { projects }),
    };
  }

  @Post('apply')
  @HttpCode(200)
  async apply(@User() user: Principal, @Req() req: DeirRequest, @Body() raw: unknown): Promise<unknown> {
    const body = asRecord(raw);
    const install = asStringList(body.install);
    const remove = asStringList(body.remove);
    const org = asString(body.org) || null;
    const project = asString(body.project);
    if (!project) throw new HttpError(400, 'project is required');
    if (req.phone) throw new HttpError(403, 'not allowed from a phone: update projects at the computer');
    needProject(user, 'manage_org', org, project);
    if (install.length || remove.length) needProject(user, 'swap_capability', org, project);
    const ctx = projectContext(this.options.home, org, project, this.options.mode === 'server');
    if (!this.options.projectUpdates) throw new HttpError(409, 'this office cannot render agents: run "deir sync --all" instead');
    const label = projectLabel(org, project);
    if (busyProjects.has(label)) throw new HttpError(409, 'an install or update is already running for this project');
    busyProjects.add(label);
    try {
      const done = await this.options.projectUpdates.apply(ctx.project.root, { install, remove, ...(this.options.skillsFetch ? { fetch: this.options.skillsFetch } : {}) });
      return { ok: true, changed: done?.changes.length ?? 0, backup: done?.backup ?? null, installed: done?.installed ?? [], removed: done?.removed ?? [], problems: done?.problems ?? [] };
    } catch (e) {
      throw new HttpError(409, `could not update ${label}: ${messageOf(e)}`);
    } finally {
      busyProjects.delete(label);
      this.seen.delete(label);
    }
  }

  /** The project's agents change with the next update, which shows what changes first. */
  @Post('both')
  @HttpCode(200)
  both(@User() user: Principal, @Req() req: DeirRequest, @Body() raw: unknown): unknown {
    const body = asRecord(raw);
    const org = asString(body.org) || null;
    const project = asString(body.project);
    if (!project) throw new HttpError(400, 'project is required');
    if (req.phone) throw new HttpError(403, 'not allowed from a phone: choose skills at the computer');
    needProject(user, 'swap_capability', org, project);
    const ctx = projectContext(this.options.home, org, project, this.options.mode === 'server');
    const areas = catalogOnly(ctx.project);
    backToBoth(ctx.project, ctx.company);
    if (areas.length) saveProject(ctx.project);
    this.seen.delete(projectLabel(org, project));
    return { ok: true, areas };
  }

  private compare(root: string, org: string | null, id: string, fresh: boolean): Compared {
    const key = projectLabel(org, id);
    // An install (from any page) writes the lock file, and a choice project.yaml: compare again.
    const stamp = ['skills.lock.json', 'project.yaml'].reduce((n, f) => n + (fs.statSync(path.join(root, '.deir', f), { throwIfNoEntry: false })?.mtimeMs ?? 0), 0);
    const last = this.seen.get(key);
    if (last && !fresh && last.stamp === stamp && Date.now() - last.at < FRESH_MS) return last.compared;
    let compared: Compared;
    try {
      const ctx = loadContext(root, this.options.home);
      const files = this.options.projectUpdates?.plan(ctx) ?? [];
      const skills = this.missingSkills(ctx);
      const files_after = skills.skills.length ? (this.options.projectUpdates?.plan(ctx, { installed: true }) ?? []) : files;
      compared = {
        name: ctx.project.name, org_name: orgOf(ctx.company) ? ctx.company.name : null,
        files, files_after, agents: agentsIn(files, ctx), ...skills, extra: extraSkills(ctx), catalog_only: catalogOnly(ctx.project), error: null,
      };
    } catch (e) {
      compared = { name: id, org_name: null, files: [], files_after: [], agents: { added: [], updated: [], removed: [] }, skills: [], skills_held: 0, missing: [], extra: [], catalog_only: [], error: messageOf(e) };
    }
    this.seen.set(key, { at: Date.now(), stamp, compared });
    return compared;
  }

  private missingSkills(ctx: ProjectContext): Pick<Behind, 'skills' | 'skills_held' | 'missing'> {
    const org = orgOf(ctx.company);
    const inPr = readSkillsPr(this.options.home, org, ctx.project.id)?.ids ?? [];
    const missing = installStatus(ctx.project, ctx.company, this.options.home).filter((i) => i.status !== 'installed');
    // A failed download may work now; what the scan stopped or a package makes will not, until the person acts.
    const held = (i: { id: string; todo: string[] }) => inPr.includes(i.id) || !i.todo.length;
    return {
      skills: missing.filter((i) => !held(i)).map((i) => {
        const gh = parseGithubSource(i.source);
        return { id: i.id, names: i.todo, source: gh ? `${gh.owner}/${gh.repo}` : i.source, ref: i.ref ? i.ref.slice(0, 7) : null, update: i.status === 'update' };
      }),
      skills_held: missing.filter((i) => held(i)).length,
      missing: missingSkills(ctx),
    };
  }
}

/** The agents whose own file changes, by name (the file's name when the agent is gone from the staff). */
function agentsIn(files: ProjectFileChange[], ctx: ProjectContext): Behind['agents'] {
  const bySlug = new Map(allAgents(ctx.company).map((a) => [a.slug, a.name]));
  const named = (kind: ProjectFileChange['kind']) => {
    const slugs = files.flatMap((f) => (f.kind === kind ? (/^\.claude\/agents\/(?:deir-)?([^/]+)\.md$/.exec(f.path)?.[1] ?? /^\.agents\/skills\/deir-agent-([^/]+)\/SKILL\.md$/.exec(f.path)?.[1] ?? []) : []));
    return [...new Set(slugs)].map((s) => bySlug.get(s) ?? s.replace(/^./, (c) => c.toUpperCase())).sort();
  };
  return { added: named('add'), updated: named('update'), removed: named('remove') };
}
