// Custom agents of an organization (or of the workspace scope of standalone projects): add one from an agent
// file, copy an existing agent into a new one, list and remove them. Also what a person sets on any agent, built-in
// or custom: on or off, and its AI tool and model. Only a human does this ("deir agent" in
// their own terminal, or the organization page); the guard refuses agents both the command and the files.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { agentFileText, agentSlug, AgentFileError, CUSTOM_DEPARTMENT, customAgentsDir, readAgentFile, type AgentFile, type AgentFileRules, type CustomAgentProblem, withAiChoice, withEnabled } from './agent-file.js';
import { agentTool, toolRefuses } from './agent-tools.js';
import { checkAiChoice, type AiChoice } from './ai-tools.js';
import { allAgents, companyExists, ensureWorkspaceScope, findAgent, loadScope, scopeCapabilityIds } from './company.js';
import { homePaths } from './paths.js';
import { allProjectRoots } from './project.js';
import { LEAD_ROLE } from './staff.js';
import { readText, writeText } from './util/fs.js';
import type { AgentDef, Company } from './types.js';

/** The folder of a scope: DEIR_HOME/companies/<org>, or DEIR_HOME/workspace for org null. */
export function scopeDirOf(org: string | null, home: string): string {
  return org ? homePaths(home).company(org) : homePaths(home).workspace;
}

/** A custom agent as the CLI and the dashboard show it. */
export interface CustomAgentInfo {
  role: string;
  name: string;
  slug: string;
  department: string;
  description: string;
  runtime: string;
  tier: string;
  /** Null: the tool's own default. */
  effort: string | null;
  tools: string[];
  disallowed_tools: string[];
  permission_mode: string;
  capabilities: string[];
  stack_layers: string[];
  writes: string[];
  enabled: boolean;
  /** The file's text, as it is on disk. */
  text: string;
}

function scope(org: string | null, home: string): Company {
  if (org && !companyExists(org, home)) throw new Error(`unknown organization "${org}"`);
  return loadScope(org, home);
}

function fileOf(org: string | null, home: string, role: string): string {
  return path.join(customAgentsDir(scopeDirOf(org, home)), `${role}.md`);
}

/** The checks for a new (or replaced) agent file of this scope; `except` is a custom role being replaced. */
function rulesFor(company: Company, except?: string): AgentFileRules {
  const others = allAgents(company).filter((a) => a.role !== except);
  return {
    departments: company.departments.map((d) => d.id).filter((id) => id !== CUSTOM_DEPARTMENT),
    needDepartment: true,
    capabilities: scopeCapabilityIds(company.dir, company.template),
    takenRoles: others.map((a) => a.role),
    takenSlugs: others.map((a) => a.slug),
  };
}

/** The custom agents of a scope, and the files that could not be used. */
export function listCustomAgents(org: string | null, home: string): { agents: CustomAgentInfo[]; problems: CustomAgentProblem[] } {
  const company = scope(org, home);
  const agents = allAgents(company)
    .filter((a) => a.custom)
    .map((a) => ({
      role: a.role,
      name: a.name,
      slug: a.slug,
      department: a.department,
      description: a.description,
      runtime: a.runtime,
      tier: a.tier,
      effort: a.effort ?? null,
      tools: a.tools,
      disallowed_tools: a.disallowedTools ?? [],
      permission_mode: a.permissionMode ?? 'default',
      capabilities: a.capabilities,
      stack_layers: a.stackLayers,
      writes: a.writes,
      enabled: a.enabled,
      text: fs.readFileSync(fileOf(org, home, a.role), 'utf8'),
    }));
  return { agents, problems: company.customAgentProblems ?? [] };
}

/**
 * Check an agent file against this scope without saving it: the agent, or AgentFileError with every
 * problem. `replace` allows the role of an existing custom agent (its file is then replaced).
 */
export function checkCustomAgent(org: string | null, text: string, home: string, opts: { replace?: boolean } = {}): AgentFile {
  const company = scope(org, home);
  const first = readAgentFile(text);
  const existing = allAgents(company).find((a) => a.role === first.role);
  if (existing && !existing.custom) throw new AgentFileError([{ field: 'role', message: `"${first.role}" is a built-in agent; pick another role` }]);
  if (existing && !opts.replace) throw new AgentFileError([{ field: 'role', message: `"${first.role}" is already a custom agent here (replace it to change it)` }]);
  return readAgentFile(text, rulesFor(company, existing ? first.role : undefined));
}

/** Save an agent file as a custom agent of the scope (after the checks). Returns the agent. */
export function addCustomAgent(org: string | null, text: string, home: string, opts: { replace?: boolean } = {}): AgentFile {
  if (!org) ensureWorkspaceScope({}, home);
  const agent = checkCustomAgent(org, text, home, opts);
  writeText(fileOf(org, home, agent.role), `${text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()}\n`);
  return agent;
}

/**
 * The agent file of an existing agent, to start a new one from: a custom agent's own file, or a built-in
 * agent's card written in the agent file format (its name, department and fields filled in).
 */
export function agentFileOf(org: string | null, key: string, home: string): string {
  const company = scope(org, home);
  const a = findAgent(company, key);
  if (!a) throw new Error(`no agent "${key}" here`);
  if (a.custom) return fs.readFileSync(fileOf(org, home, a.role), 'utf8');
  return agentFileText({
    role: a.role,
    name: a.name,
    description: a.description,
    department: a.department,
    runtime: a.runtime,
    tier: a.tier,
    ...(a.effort ? { effort: a.effort } : {}),
    tools: a.tools,
    disallowedTools: a.disallowedTools ?? [],
    permissionMode: a.permissionMode ?? 'default',
    capabilities: a.capabilities,
    stackLayers: a.stackLayers,
    writes: a.writes,
    enabled: true,
    body: a.body,
  });
}

/** Copy an existing agent (built-in or custom) into a new custom agent with its own role and name. */
export function copyAgent(org: string | null, from: string, role: string, name: string, home: string): AgentFile {
  const source = readAgentFile(agentFileOf(org, from, home));
  return addCustomAgent(org, agentFileText({ ...source, role, name, enabled: true }), home);
}

/** Change a scope's roster.yaml, its comments kept. */
function editRoster(company: Company, edit: (doc: YAML.Document) => void): void {
  const file = path.join(company.dir, 'roster.yaml');
  const doc = YAML.parseDocument(fs.existsSync(file) ? readText(file) : '');
  if (!YAML.isMap(doc.get('agents'))) doc.set('agents', doc.createNode({}));
  edit(doc);
  writeText(file, doc.toString({ lineWidth: 0 }));
}

/** Set fields of one agent in a roster document. */
function setInRoster(doc: YAML.Document, role: string, fields: Record<string, unknown>): void {
  if (!YAML.isMap(doc.getIn(['agents', role]))) doc.setIn(['agents', role], doc.createNode({}));
  for (const [key, value] of Object.entries(fields)) doc.setIn(['agents', role, key], value);
}

/**
 * Switch one agent, or every agent of a department, on or off for a whole organization: the built-in ones in
 * its roster.yaml (comments kept), the custom ones in their own file. An agent that is off is off in every
 * project; each project keeps its own staff list for when it comes back. The chief of staff stays on.
 * Returns the roles that changed.
 */
export function setOrgStaff(org: string, target: { role: string } | { department: string }, on: boolean, home: string): string[] {
  const company = scope(org, home);
  const all = allAgents(company);
  if ('role' in target) {
    if (!all.some((a) => a.role === target.role)) throw new Error(`no role "${target.role}" in the roster`);
    if (target.role === LEAD_ROLE && !on) throw new Error('the chief of staff leads every project and cannot be switched off');
  } else if (!company.departments.some((d) => d.id === target.department)) throw new Error(`no department "${target.department}"`);
  const agents = all.filter((a) => a.enabled !== on && a.role !== LEAD_ROLE && ('role' in target ? a.role === target.role : a.department === target.department));
  const builtIn = agents.filter((a) => !a.custom);
  if (builtIn.length) {
    editRoster(company, (doc) => {
      for (const a of builtIn) setInRoster(doc, a.role, { enabled: on });
    });
  }
  for (const a of agents.filter((x) => x.custom)) {
    const file = fileOf(org, home, a.role);
    writeText(file, withEnabled(readText(file), on));
  }
  return agents.map((a) => a.role);
}

/**
 * Set the AI tool, model and effort of one agent for its whole scope: a built-in one in roster.yaml, where updates of
 * Deir leave it alone, a custom one in its own file. `null` gives a built-in agent back to Deir's own choice.
 * Returns the agent as it is now.
 */
export function setAgentAi(org: string | null, key: string, choice: AiChoice | null, home: string): AgentDef {
  if (choice) checkAiChoice(choice);
  const a = findAgent(scope(org, home), key);
  if (!a) throw new Error(`no agent "${key}" here`);
  const tool = choice && agentTool(choice.tool);
  const refused = tool && toolRefuses(tool, a);
  if (refused) throw new Error(refused);
  if (a.custom) {
    if (!choice) throw new Error(`"${a.role}" is a custom agent: Deir has no choice of its own for it`);
    const file = fileOf(org, home, a.role);
    const text = withAiChoice(readText(file), choice);
    readAgentFile(text);
    writeText(file, text);
  } else {
    if (!org) ensureWorkspaceScope({}, home);
    editRoster(scope(org, home), (doc) => {
      if (choice) {
        setInRoster(doc, a.role, { runtime: choice.tool, tier: choice.model });
        if (choice.effort) return setInRoster(doc, a.role, { effort: choice.effort });
        if (doc.hasIn(['agents', a.role, 'effort'])) doc.deleteIn(['agents', a.role, 'effort']);
        return;
      }
      for (const field of ['runtime', 'tier', 'effort']) if (doc.hasIn(['agents', a.role, field])) doc.deleteIn(['agents', a.role, field]);
      const left = doc.getIn(['agents', a.role]);
      if (YAML.isMap(left) && !left.items.length) doc.deleteIn(['agents', a.role]);
    });
  }
  return findAgent(scope(org, home), a.role)!;
}

/** Remove a custom agent of the scope (built-in agents are switched off with "deir staff", never removed). */
export function removeCustomAgent(org: string | null, key: string, home: string): string {
  const company = scope(org, home);
  const a = findAgent(company, key);
  const file = a ? fileOf(org, home, a.role) : fileOf(org, home, agentSlug(key));
  if (a && !a.custom) throw new Error(`"${a.role}" is a built-in agent: switch it off with "deir staff remove ${a.role}" instead`);
  if (!fs.existsSync(file)) throw new Error(`no custom agent "${key}" here`);
  fs.rmSync(file);
  return a?.role ?? agentSlug(key);
}

/** The project roots of a scope on this machine (to render their agents again after a change). */
export function scopeProjectRoots(org: string | null, home: string): string[] {
  return allProjectRoots(home, [org]).map(({ entry }) => entry.local_path ?? entry.path);
}
