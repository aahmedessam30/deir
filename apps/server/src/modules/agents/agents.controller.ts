// The Team page of an organization: its own departments (add, change, remove), and its custom agents (the
// format, checking and adding an agent file, the file of an existing agent to start a copy from, removing one).
// Reading needs a role in the organization; adding and removing need owner or admin. Agents never reach
// these routes: they have no session, and the guard refuses them the files and "deir agent".
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import {
  AGENT_FILE_FORMAT, AgentFileError, addCustomAgent, agentFileOf, allAgents, asRecord, asString, checkCustomAgent, COMMON_TOOLS, companyExists, DEPARTMENT_COLOURS, DEPARTMENT_ICONS, departmentView, listCustomAgents,
  loadCompany, PERMISSION_MODES, removeCustomAgent, removeDepartment, roleIn, saveDepartment, scopeCapabilityIds, scopeProjectRoots, type AgentFile, type Principal,
} from '@deir/core';
import { need } from '../../common/access.js';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** Owners and admins of the organization (and the workspace owner) manage its custom agents. */
function canManageAgents(user: Principal, org: string): boolean {
  const role = roleIn(user, org);
  return role === 'owner' || role === 'admin';
}

@Controller('api')
export class AgentsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private org(user: Principal, org: string, manage: boolean): void {
    if (!companyExists(org, this.options.home)) throw new HttpError(404, `no organization ${org}`);
    need(user, 'read', org);
    if (manage && !canManageAgents(user, org)) throw new HttpError(403, `not allowed: only owners and admins change the agents of ${org}`);
  }

  private rendered(org: string): void {
    for (const root of scopeProjectRoots(org, this.options.home)) this.options.onProjectChanged?.(root);
  }

  @Get('companies/:org/agents')
  list(@User() user: Principal, @Param('org') org: string): Record<string, unknown> {
    this.org(user, org, false);
    const home = this.options.home;
    const company = loadCompany(org, home);
    const { agents, problems } = listCustomAgents(org, home);
    return {
      can_manage: canManageAgents(user, org),
      format: AGENT_FILE_FORMAT,
      agents,
      problems,
      existing: allAgents(company).map((a) => ({ role: a.role, name: a.name, department: a.department, description: a.description, custom: a.custom === true })),
      departments: company.departments.filter((d) => d.id !== 'custom').map(departmentView),
      colours: DEPARTMENT_COLOURS,
      icons: DEPARTMENT_ICONS,
      capabilities: scopeCapabilityIds(company.dir, company.template),
      tools: COMMON_TOOLS,
      permission_modes: PERMISSION_MODES,
    };
  }

  /** Body { text, replace?, check? }: check only (nothing saved) or save. 400 lists every problem in details.problems. */
  @Post('companies/:org/agents')
  @HttpCode(200)
  add(@User() user: Principal, @Param('org') org: string, @Body() raw: unknown): { agent: AgentFile; saved: boolean } {
    this.org(user, org, true);
    const body = asRecord(raw);
    const text = asString(body.text);
    if (!text.trim()) throw new HttpError(400, 'text is required: the agent file');
    const opts = { replace: body.replace === true };
    try {
      if (body.check === true) return { agent: checkCustomAgent(org, text, this.options.home, opts), saved: false };
      const agent = addCustomAgent(org, text, this.options.home, opts);
      this.rendered(org);
      return { agent, saved: true };
    } catch (e) {
      if (e instanceof AgentFileError) throw new HttpError(400, e.message, undefined, { problems: e.problems }, 'invalid_agent_file');
      throw new HttpError(400, messageOf(e));
    }
  }

  /** The agent file of an existing agent (built-in or custom), to start a new one from. */
  @Get('companies/:org/agents/:role/file')
  file(@User() user: Principal, @Param('org') org: string, @Param('role') role: string): { text: string } {
    this.org(user, org, false);
    try {
      return { text: agentFileOf(org, role, this.options.home) };
    } catch (e) {
      throw new HttpError(404, messageOf(e));
    }
  }

  /** Body { id?, name, name_ar, colour, icon }: a new department, or (with id) a change to one the organization added. */
  @Post('companies/:org/departments')
  @HttpCode(200)
  saveDepartment(@User() user: Principal, @Param('org') org: string, @Body() raw: unknown): { department: Record<string, unknown> } {
    this.org(user, org, true);
    const b = asRecord(raw);
    try {
      return { department: { ...saveDepartment(org, { ...(b.id ? { id: asString(b.id) } : {}), name: asString(b.name), name_ar: asString(b.name_ar), colour: asString(b.colour), icon: asString(b.icon) }, this.options.home) } };
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
  }

  @Delete('companies/:org/departments/:id')
  removeDepartment(@User() user: Principal, @Param('org') org: string, @Param('id') id: string): { ok: true } {
    this.org(user, org, true);
    try {
      removeDepartment(org, id, this.options.home);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
    return { ok: true };
  }

  @Delete('companies/:org/agents/:role')
  remove(@User() user: Principal, @Param('org') org: string, @Param('role') role: string): { ok: true; role: string } {
    this.org(user, org, true);
    let removed: string;
    try {
      removed = removeCustomAgent(org, role, this.options.home);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
    this.rendered(org);
    return { ok: true, role: removed };
  }
}
