// Helpers for adding a project from the dashboard (the project itself is created by POST /api/projects).
// Read-only. Only people who can add a project somewhere use them: the workspace owner, or an owner of at
// least one organization (manage_org), or of the organization named in ?org=.
//
//   GET  /api/project-setup/options          organizations the person can add a project to, standalone or not
//   POST /api/projects/validate-path {path}   the path's form, what it means on this machine, what is there
//   GET  /api/stacks/detect?path=             the stack of the code in a folder, with the files that show it
//   GET  /api/project-setup/staff?org=&stack=&new=1   who should work on a project with that stack
//   GET  /api/project-setup/id-taken?id=     is a project id used already
import path from 'node:path';
import { Body, Controller, Get, HttpCode, Inject, Post, Query } from '@nestjs/common';
import {
  allScopes, asRecord, asString, can, checkProjectPath, companyExists, detectStackWithEvidence, homePaths, hostKind, listCompanies, listProjects,
  loadCompany, loadScope, loadStacks, normalizeStack, readYaml, realPath, resolveProjectPath, roleIn, samePath, scopesOfProject, stackProblems, suggestStaff, type Principal,
} from '@deir/core';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** ?org=: undefined when left out, null for "none" (standalone), else the organization id. */
function orgParam(v: string | undefined): string | null | undefined {
  if (v === undefined || v === '') return undefined;
  return v === 'none' ? null : v;
}

function refused(org: string | null | undefined): HttpError {
  return new HttpError(403, org === null ? 'not allowed: only the workspace owner adds standalone projects' : org ? `not allowed: manage org in ${org}` : 'not allowed: you cannot add projects');
}

@Controller('api')
export class ProjectSetupController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  /** Can this person add a project to `org` (null: standalone), or, with org undefined, anywhere? */
  private canAdd(user: Principal, org?: string | null): boolean {
    if (org === null) return user.workspaceOwner;
    if (org) return can(user, 'manage_org', org);
    return user.workspaceOwner || listCompanies(this.home).some((id) => can(user, 'manage_org', id));
  }

  @Get('project-setup/options')
  options_(@User() user: Principal): unknown {
    const home = this.home;
    if (!this.canAdd(user)) throw refused(undefined);
    const orgs = listCompanies(home)
      .filter((id) => can(user, 'manage_org', id))
      .map((id) => {
        const co = loadCompany(id, home);
        const cfg = asRecord(readYaml(path.join(homePaths(home).company(id), 'company.yaml'), {}));
        return { id, name: co.name, template: co.template, git_owner: asString(cfg.git_owner) || null, projects: listProjects(id, home).length, role: roleIn(user, id) };
      });
    return { orgs, can_standalone: user.workspaceOwner, standalone_projects: listProjects(null, home).length, host: hostKind(), catalog_total: loadStacks().size };
  }

  @Post('projects/validate-path')
  @HttpCode(200)
  validatePath(@User() user: Principal, @Body() raw: unknown): unknown {
    const home = this.home;
    const body = asRecord(raw);
    const org = body.org === undefined || body.org === '' ? undefined : body.org === null || body.org === 'none' ? null : asString(body.org);
    if (!this.canAdd(user, org)) throw refused(org);
    const check = checkProjectPath(asString(body.path));
    // Is another project registered at the same folder already?
    const taken: { org: string | null; id: string; name: string }[] = [];
    if (check.given && !check.problems.length) {
      // A folder on this machine is compared by its real path: a symlink (/var -> /private/var on macOS) or a
      // Windows short name must not hide that it is registered already.
      const here = check.local ? realPath(check.local) : null;
      const sameHere = (p: string | undefined) => Boolean(p && here && samePath(realPath(resolveProjectPath(p)), here));
      for (const scope of allScopes(home, listCompanies(home))) {
        for (const p of listProjects(scope, home)) {
          if (p.path && (samePath(p.path, check.register_as) || sameHere(p.local_path) || sameHere(p.path))) {
            const visible = scope === null ? user.workspaceOwner : can(user, 'read', scope);
            taken.push(visible ? { org: scope, id: p.id, name: p.name } : { org: null, id: '', name: 'a project you cannot see' });
          }
        }
      }
    }
    return { ...check, registered: taken };
  }

  @Get('stacks/detect')
  detect(@User() user: Principal, @Query('org') rawOrg?: string, @Query('path') rawPath?: string): unknown {
    const org = orgParam(rawOrg);
    if (!this.canAdd(user, org)) throw refused(org);
    const check = checkProjectPath(rawPath ?? '');
    if (check.problems.length) throw new HttpError(400, check.problems.join(' '), undefined, { check });
    if (!check.exists || !check.is_directory) throw new HttpError(404, `no folder at ${check.local || check.given} on this machine`, undefined, { check });
    const { stack, detected } = detectStackWithEvidence(check.local);
    return { check, stack, detected, empty: check.is_empty };
  }

  @Get('project-setup/staff')
  staff(@User() user: Principal, @Query('org') rawOrg?: string, @Query('stack') rawStack?: string, @Query('new') rawNew?: string): unknown {
    const home = this.home;
    const org = orgParam(rawOrg);
    if (org ? !can(user, 'read', org) : !this.canAdd(user)) throw refused(org);
    if (org && !companyExists(org, home)) throw new HttpError(404, `no company ${org}`);
    let stackRaw: unknown = {};
    const q = rawStack ?? '';
    if (q) {
      try {
        stackRaw = JSON.parse(q);
      } catch {
        throw new HttpError(400, 'stack must be JSON: {"backend":["laravel"], ...}');
      }
    }
    const stack = normalizeStack(stackRaw);
    const problems = stackProblems(stack);
    if (problems.length) throw new HttpError(400, problems.join('; '));
    const isNew = ['1', 'true', 'yes'].includes((rawNew ?? '').toLowerCase());
    const company = loadScope(org ?? null, home);
    const staff = suggestStaff(company, stack, { isNew });
    return { org: org ?? null, staff, suggested: staff.filter((s) => s.suggested).length, total: staff.length };
  }

  // Is a project id in use already (in any scope)? Scopes the person cannot read show as "hidden".
  @Get('project-setup/id-taken')
  idTaken(@User() user: Principal, @Query('id') rawId?: string): unknown {
    if (!this.canAdd(user)) throw refused(undefined);
    const id = rawId ?? '';
    const scopes = id ? scopesOfProject(id, this.home) : [];
    return { id, taken: scopes.length > 0, scopes: scopes.map((s) => (s === null ? (user.workspaceOwner ? 'standalone' : 'hidden') : can(user, 'read', s) ? s : 'hidden')) };
  }
}
