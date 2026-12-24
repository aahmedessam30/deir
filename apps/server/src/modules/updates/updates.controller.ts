// What is behind in the projects on this machine: agent files an update of Deir (or of the staff) would change,
// and skills that are not installed. GET /api/updates lists it for every project the person can read;
// POST /api/updates/apply { org, project } brings one project's files up to date, copying them aside first.
// Skills are installed through each project's own route (/skills/install), which has its own checks.
import fs from 'node:fs';
import path from 'node:path';
import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import {
  allAgents, allProjectRoots, allScopes, asRecord, asString, canProject, installStatus, listCompanies, listSessions, loadContext, orgOf, parseGithubSource, readInstallProblems, readSkillsPr, type Principal, type ProjectContext,
} from '@deir/core';
import { needProject, projectContext, projectLabel } from '../../common/access.js';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { User, type DeirRequest } from '../../common/http/request.js';
import { hasSyncedData, syncKey } from '../../common/synced.js';
import { SERVER_OPTIONS, type ProjectFileChange, type ServerOptions } from '../../server-options.js';

/** How long one project's comparison is reused: Home asks on every visit and event. The Updates page compares again. */
const FRESH_MS = 5 * 60_000;
/** A session with no end and a sign of life this recent may still be open. */
const SESSION_MS = 12 * 3_600_000;

interface MissingSkill {
  id: string;
  names: string[];
  source: string;
  ref: string | null;
  update: boolean;
}

interface Behind {
  files: ProjectFileChange[];
  /** Agents by name; an agent rendered for two runtimes counts once. */
  agents: { added: string[]; updated: string[]; removed: string[] };
  skills: MissingSkill[];
  /** Missing skills an install here would not add: the scan stopped them, their package makes them, or they wait in an open pull request. */
  skills_held: number;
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
        open_sessions: listSessions(root).filter((s) => !s.ended_at && Date.now() - Date.parse(s.last_at) < SESSION_MS).length,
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
  apply(@User() user: Principal, @Req() req: DeirRequest, @Body() raw: unknown): unknown {
    const body = asRecord(raw);
    const org = asString(body.org) || null;
    const project = asString(body.project);
    if (!project) throw new HttpError(400, 'project is required');
    if (req.phone) throw new HttpError(403, 'not allowed from a phone: update projects at the computer');
    needProject(user, 'manage_org', org, project);
    const ctx = projectContext(this.options.home, org, project, this.options.mode === 'server');
    if (!this.options.projectUpdates) throw new HttpError(409, 'this office cannot render agents: run "deir sync --all" instead');
    this.seen.delete(projectLabel(org, project));
    try {
      const done = this.options.projectUpdates.apply(ctx.project.root);
      return { ok: true, changed: done?.changes.length ?? 0, backup: done?.backup ?? null };
    } catch (e) {
      throw new HttpError(409, `could not update ${projectLabel(org, project)}: ${messageOf(e)}`);
    }
  }

  private compare(root: string, org: string | null, id: string, fresh: boolean): Compared {
    const key = projectLabel(org, id);
    // An install (from any page) writes the lock file: compare again.
    const stamp = fs.statSync(path.join(root, '.deir', 'skills.lock.json'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const last = this.seen.get(key);
    if (last && !fresh && last.stamp === stamp && Date.now() - last.at < FRESH_MS) return last.compared;
    let compared: Compared;
    try {
      const ctx = loadContext(root, this.options.home);
      const files = this.options.projectUpdates?.plan(ctx) ?? [];
      compared = { name: ctx.project.name, org_name: orgOf(ctx.company) ? ctx.company.name : null, files, agents: agentsIn(files, ctx), ...this.missingSkills(ctx), error: null };
    } catch (e) {
      compared = { name: id, org_name: null, files: [], agents: { added: [], updated: [], removed: [] }, skills: [], skills_held: 0, error: messageOf(e) };
    }
    this.seen.set(key, { at: Date.now(), stamp, compared });
    return compared;
  }

  private missingSkills(ctx: ProjectContext): Pick<Behind, 'skills' | 'skills_held'> {
    const org = orgOf(ctx.company);
    const problems = readInstallProblems(this.options.home, org, ctx.project.id);
    const inPr = readSkillsPr(this.options.home, org, ctx.project.id)?.ids ?? [];
    const missing = installStatus(ctx.project, ctx.company, this.options.home).filter((i) => i.status !== 'installed');
    // A failed download may work now; what the scan stopped or a package makes will not, until the person acts.
    const held = (id: string) => inPr.includes(id) || ['flagged', 'template'].includes(problems[id]?.kind ?? '');
    return {
      skills: missing.filter((i) => !held(i.id)).map((i) => {
        const gh = parseGithubSource(i.source);
        return { id: i.id, names: i.names, source: gh ? `${gh.owner}/${gh.repo}` : i.source, ref: i.ref ? i.ref.slice(0, 7) : null, update: i.status === 'update' };
      }),
      skills_held: missing.filter((i) => held(i.id)).length,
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
