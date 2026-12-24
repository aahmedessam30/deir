// The Team page of an organization: its own departments (add, change, remove), and its custom agents (the
// format, checking and adding an agent file, the file of an existing agent to start a copy from, removing one),
// and the AI tool, model and effort of any agent.
// Reading needs a role in the organization; adding and removing need owner or admin. Agents never reach
// these routes: they have no session, and the guard refuses them the files and "deir agent".
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Res } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import {
  AGENT_FILE_FORMAT, AgentFileError, addCustomAgent, agentDefault, agentFileOf, aiTools, allAgents, allProjectRoots, asRecord, canProject, asString, checkAiChoice, checkCustomAgent, COMMON_TOOLS, companyExists, DEPARTMENT_COLOURS, DEPARTMENT_ICONS, departmentView, findAgent, listCustomAgents,
  loadCompany, loadContext, PERMISSION_MODES, removeCustomAgent, removeDepartment, roleIn, saveDepartment, scopeCapabilityIds, scopeProjectRoots, setAgentAi, setAgentDefault, WriteError, writeInstructions, type AgentFile, type AiChoice, type Principal,
} from '@deir/core';
import { need } from '../../common/access.js';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { openSessions } from '../../common/open-sessions.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** Owners and admins of the organization (and the workspace owner) manage its custom agents. */
function canManageAgents(user: Principal, org: string): boolean {
  const role = roleIn(user, org);
  return role === 'owner' || role === 'admin';
}

/** { tool, model, effort? }: an empty or missing effort leaves it to the tool. */
function choiceOf(v: unknown): AiChoice {
  const r = asRecord(v);
  const effort = asString(r.effort);
  return { tool: asString(r.tool), model: asString(r.model), ...(effort ? { effort } : {}) };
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

  /** The organization's projects on this computer: the agents that work in each, and how many sessions may be open. */
  private projects(user: Principal, org: string): { id: string; name: string; agents: string[]; open_sessions: number }[] {
    const home = this.options.home;
    return allProjectRoots(home, [org]).filter(({ entry }) => canProject(user, 'read', org, entry.id)).flatMap(({ entry }) => {
      const root = entry.local_path ?? entry.path;
      try {
        const { project, company } = loadContext(root, home);
        return [{ id: entry.id, name: project.name, agents: allAgents(company).filter((a) => a.enabled).map((a) => a.role), open_sessions: openSessions(root) }];
      } catch {
        return []; // a project that cannot be read is not rendered either; Updates shows why
      }
    });
  }

  @Get('companies/:org/agents')
  list(@User() user: Principal, @Param('org') org: string): Record<string, unknown> {
    this.org(user, org, false);
    const home = this.options.home;
    const company = loadCompany(org, home);
    const local = this.options.mode === 'local';
    const { agents, problems } = listCustomAgents(org, home);
    return {
      can_manage: canManageAgents(user, org),
      format: AGENT_FILE_FORMAT,
      agents,
      problems,
      existing: allAgents(company).map((a) => ({ role: a.role, name: a.name, department: a.department, description: a.description, custom: a.custom === true, runtime: a.runtime, tier: a.tier, effort: a.effort ?? null, deir_choice: a.deirChoice ?? null })),
      projects: this.projects(user, org),
      departments: company.departments.filter((d) => d.id !== 'custom').map(departmentView),
      colours: DEPARTMENT_COLOURS,
      icons: DEPARTMENT_ICONS,
      capabilities: scopeCapabilityIds(company.dir, company.template),
      tools: COMMON_TOOLS,
      permission_modes: PERMISSION_MODES,
      // A server's own programs say nothing about the reader's computer, and it never spends its plan on a request.
      ai: { tools: aiTools(local ? this.options.ai?.env : null), default: agentDefault(org, home), can_write: local },
    };
  }

  /** Body { text, replace?, check?, remember? }: check only (nothing saved) or save; remember { tool, model, effort? } also makes them the organization's default. 400 lists every problem in details.problems. */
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
      const remember = body.remember ? choiceOf(body.remember) : null;
      if (remember) checkAiChoice(remember);
      const agent = addCustomAgent(org, text, this.options.home, opts);
      if (remember) setAgentDefault(org, remember, this.options.home);
      this.rendered(org);
      return { agent, saved: true };
    } catch (e) {
      if (e instanceof AgentFileError) throw new HttpError(400, e.message, undefined, { problems: e.problems }, 'invalid_agent_file');
      throw new HttpError(400, messageOf(e));
    }
  }

  /**
   * Body { answers, tool, model }: the agent's instructions, written by that tool on this computer. Text only,
   * nothing is saved, and it is stopped when the browser goes away. Its code says why nothing was written.
   */
  @Post('companies/:org/agents/write')
  @HttpCode(200)
  async write(@User() user: Principal, @Param('org') org: string, @Body() raw: unknown, @Res({ passthrough: true }) res: ServerResponse): Promise<{ text: string }> {
    this.org(user, org, true);
    if (this.options.mode !== 'local') throw new HttpError(403, 'writing with AI works at your own computer only');
    const body = asRecord(raw);
    const a = asRecord(body.answers);
    const may = asRecord(a.may);
    const words = (v: unknown) => asString(v).trim().slice(0, 2000);
    const answers = { name: words(a.name), job: words(a.job), reads: words(a.reads), gives: words(a.gives), never: words(a.never), may: { write: may.write === true, web: may.web === true, commands: may.commands === true } };
    if (!answers.name || !answers.job) throw new HttpError(400, 'the name and the job are required');
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) gone.abort();
    });
    try {
      return { text: await writeInstructions(answers, choiceOf(body), { ...this.options.ai, signal: gone.signal }) };
    } catch (e) {
      if (e instanceof WriteError) throw new HttpError(409, e.message, undefined, undefined, `write_${e.problem}`);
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

  /** Body { tool, model, effort? }, or { default: true } to give a built-in agent back to Deir's own choice. */
  @Put('companies/:org/agents/:role/ai')
  setAi(@User() user: Principal, @Param('org') org: string, @Param('role') role: string, @Body() raw: unknown): { agent: Record<string, unknown> } {
    this.org(user, org, true);
    const body = asRecord(raw);
    if (!findAgent(loadCompany(org, this.options.home), role)) throw new HttpError(404, `no agent ${role} in ${org}`);
    let a: ReturnType<typeof setAgentAi>;
    try {
      a = setAgentAi(org, role, body.default === true ? null : choiceOf(body), this.options.home);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
    this.rendered(org);
    return { agent: { role: a.role, name: a.name, runtime: a.runtime, tier: a.tier, effort: a.effort ?? null, deir_choice: a.deirChoice ?? null } };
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
