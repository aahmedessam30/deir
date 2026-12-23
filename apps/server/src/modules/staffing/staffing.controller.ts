// An organization's staff: which agents its projects may use (/api/companies/<org>/staff).
// A project's staff: switch a department on or off for this project, or staff/unstaff one role. The agents
// are rendered again. Both scopes: /api/companies/<org>/projects/<id> and /api/projects/<id> (?org=).
import { Body, Controller, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { asRecord, asString, companyExists, loadScope, scopeProjectRoots, setOrgStaff, setProjectDepartment, setProjectRole, type Principal } from '@deir/core';
import { need, needProject, projectContext } from '../../common/access.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api')
export class StaffingController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  /** Body { role, on } or { department, on }: off here is off in every project of the organization. */
  @Post('companies/:org/staff')
  @HttpCode(200)
  organizationStaff(@User() user: Principal, @Param('org') org: string, @Body() raw: unknown): { ok: true; changed: string[] } {
    const home = this.options.home;
    if (!companyExists(org, home)) throw new HttpError(404, `no organization ${org}`);
    need(user, 'manage_org', org);
    const body = asRecord(raw);
    const department = asString(body.department);
    const role = asString(body.role);
    if (!department && !role) throw new HttpError(400, 'department or role is required');
    if (typeof body.on !== 'boolean') throw new HttpError(400, 'on must be true or false');
    let changed: string[];
    try {
      changed = setOrgStaff(org, department ? { department } : { role }, body.on, home);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : String(e));
    }
    if (changed.length) for (const root of scopeProjectRoots(org, home)) this.options.onProjectChanged?.(root);
    return { ok: true, changed };
  }

  @Post('companies/:org/projects/:project/staff')
  @HttpCode(200)
  orgStaff(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Body() body: unknown): { ok: true } {
    return this.staff(user, org || null, project, body);
  }

  @Post('projects/:project/staff')
  @HttpCode(200)
  projectStaff(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Body() body: unknown): { ok: true } {
    return this.staff(user, org || null, project, body);
  }

  private staff(user: Principal, org: string | null, project: string, raw: unknown): { ok: true } {
    const home = this.options.home;
    needProject(user, 'manage_org', org, project);
    const ctx = projectContext(home, org, project, this.options.mode === 'server');
    const body = asRecord(raw);
    const department = asString(body.department);
    const role = asString(body.role);
    const on = body.on === null ? null : body.on === true;
    const actor = `human:dashboard:${user.id}`;
    try {
      if (department) {
        if (!ctx.company.departments.some((d) => d.id === department)) throw new Error(`no department "${department}"`);
        setProjectDepartment(ctx.project.root, department, on, actor);
      } else if (role) setProjectRole(ctx.project.root, loadScope(ctx.project.company, home, ctx.project.name), role, on === true, actor);
      else throw new Error('department or role is required');
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : String(e));
    }
    this.options.onProjectChanged?.(ctx.project.root);
    return { ok: true };
  }
}
