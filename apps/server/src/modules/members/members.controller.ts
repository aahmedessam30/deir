// Members: an organization's (the workspace owner owns every organization and is listed first) and a
// project's (roles on that project only, on top of organization roles; the only way, besides the workspace
// owner, to reach a standalone project). Adding someone needs their account to exist already; people without
// one are invited (invites.controller.ts).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import {
  asRecord, asString, can, canProject, companyExists, findProjectEntry, findUserByEmail, getUser, isRole, listMembers, listProjectMembers, removeMember, roleTable, ROLES,
  removeProjectMember, setMember, setProjectMember, workspaceOwnerId, type Principal, type User as Account,
} from '@deir/core';
import { need, needProject, projectLabel } from '../../common/access.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User, type DeirRequest } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

const ORG = 'companies/:org/projects/:project';
const ONE = 'projects/:project';

@Controller('api')
export class MembersController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  /** The role and the account a request names ({ role, userId } or { role, email }). */
  private who(raw: unknown): { role: string; user: Account } {
    const body = asRecord(raw);
    const role = asString(body.role, 'member');
    if (!isRole(role)) throw new HttpError(400, `role must be one of ${ROLES.join(', ')}`);
    const user = asString(body.userId) ? getUser(asString(body.userId), this.home) : findUserByEmail(asString(body.email), this.home);
    if (!user) throw new HttpError(404, 'no account with that email; invite them (Team, Invite a person) or create it with "deir user add" in a terminal');
    return { role, user };
  }

  @Get('companies/:org/members')
  orgMembers(@User() user: Principal, @Param('org') org: string, @Req() req: DeirRequest): unknown {
    const home = this.home;
    need(user, 'read', org);
    if (!companyExists(org, home)) throw new HttpError(404, `no company ${org}`);
    const ownerId = workspaceOwnerId(home);
    const owner = ownerId ? getUser(ownerId, home) : undefined;
    const rows = listMembers(org, home)
      .filter((m) => m.userId !== ownerId)
      .map((m) => {
        const u = getUser(m.userId, home);
        return { userId: m.userId, name: u?.name ?? m.userId, email: u?.email ?? '', role: m.role, workspaceOwner: false };
      });
    return {
      org,
      // A paired phone reads the list only: adding and removing people stays on the computer.
      canManage: !req.phone && can(user, 'manage_members', org),
      // The rule table (permissions.ts), so the dashboard's Roles card shows exactly what the office checks.
      roleTable: roleTable(),
      members: [...(owner ? [{ userId: owner.id, name: owner.name, email: owner.email, role: 'owner', workspaceOwner: true }] : []), ...rows],
    };
  }

  @Post('companies/:org/members')
  @HttpCode(200)
  addOrgMember(@User() user: Principal, @Param('org') org: string, @Body() raw: unknown): unknown {
    need(user, 'manage_members', org);
    if (!companyExists(org, this.home)) throw new HttpError(404, `no company ${org}`);
    const { role, user: account } = this.who(raw);
    if (account.id === workspaceOwnerId(this.home)) throw new HttpError(409, 'the workspace owner owns every organization already');
    const m = setMember(org, account.id, role as Parameters<typeof setMember>[2], this.home);
    return { ...m, name: account.name, email: account.email };
  }

  @Delete('companies/:org/members/:userId')
  @HttpCode(200)
  removeOrgMember(@User() user: Principal, @Param('org') org: string, @Param('userId') userId: string): unknown {
    need(user, 'manage_members', org);
    if (!removeMember(org, userId, this.home)) throw new HttpError(404, `${userId} is not a member of ${org}`);
    return { ok: true };
  }

  // ---- A project's members, both scopes ----

  @Get(`${ORG}/members`)
  orgProjectMembers(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Req() req: DeirRequest): unknown {
    return this.projectMembers(user, org, project, Boolean(req.phone));
  }
  @Get(`${ONE}/members`)
  oneProjectMembers(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Req() req: DeirRequest): unknown {
    return this.projectMembers(user, org || null, project, Boolean(req.phone));
  }

  @Post(`${ORG}/members`)
  @HttpCode(200)
  orgAddProjectMember(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Body() raw: unknown): unknown {
    return this.addProjectMember(user, org, project, raw);
  }
  @Post(`${ONE}/members`)
  @HttpCode(200)
  oneAddProjectMember(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Body() raw: unknown): unknown {
    return this.addProjectMember(user, org || null, project, raw);
  }

  @Delete(`${ORG}/members/:userId`)
  @HttpCode(200)
  orgRemoveProjectMember(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('userId') userId: string): unknown {
    return this.removeProjectMember(user, org, project, userId);
  }
  @Delete(`${ONE}/members/:userId`)
  @HttpCode(200)
  oneRemoveProjectMember(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('userId') userId: string): unknown {
    return this.removeProjectMember(user, org || null, project, userId);
  }

  private projectMembers(user: Principal, org: string | null, project: string, phone: boolean): unknown {
    needProject(user, 'read', org, project);
    if (!findProjectEntry(org, project, this.home)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    return {
      org,
      project,
      canManage: !phone && canProject(user, 'manage_members', org, project),
      members: listProjectMembers(org, project, this.home).map((m) => {
        const u = getUser(m.userId, this.home);
        return { userId: m.userId, name: u?.name ?? m.userId, email: u?.email ?? '', role: m.role };
      }),
    };
  }

  private addProjectMember(user: Principal, org: string | null, project: string, raw: unknown): unknown {
    needProject(user, 'manage_members', org, project);
    if (!findProjectEntry(org, project, this.home)) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
    const { role, user: account } = this.who(raw);
    if (account.id === workspaceOwnerId(this.home)) throw new HttpError(409, 'the workspace owner owns every project already');
    const m = setProjectMember(org, project, account.id, role as Parameters<typeof setProjectMember>[3], this.home);
    return { ...m, name: account.name, email: account.email };
  }

  private removeProjectMember(user: Principal, org: string | null, project: string, userId: string): unknown {
    needProject(user, 'manage_members', org, project);
    if (!removeProjectMember(org, project, userId, this.home)) throw new HttpError(404, `${userId} has no role on ${projectLabel(org, project)}`);
    return { ok: true };
  }
}
