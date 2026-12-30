// Companies: a template (departments, agent cards, capabilities) plus the company's own files in
// DEIR_HOME/companies/<id>/ (company.yaml, roster.yaml overrides, projects.yaml registry).
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { deirHome, homePaths, templatesDir } from './paths.js';
import { parseYaml, readText, readYaml, writeText, writeYaml } from './util/fs.js';
import { asArray, asBool, asRecord, asString, asStringList, isRecord } from './util/coerce.js';
import { aiModelOf, aiTools } from './ai-tools.js';
import { agentSlug, CUSTOM_DEPARTMENT, loadCustomAgentFiles, type CustomAgentProblem } from './agent-file.js';
import { readOrgDepartments } from './org-departments.js';
import { budgetProblems, budgetToYaml, parseBudgetPolicy } from './budget-policy.js';
import { ownPrices } from './prices.js';
import type { AgentDef, BudgetPolicy, Company, Department, ModelTier, PreloadChoice, RuntimeId } from './types.js';
import { RUNTIMES } from './types.js';

/** A parsed agent card: frontmatter fields and body. */
export interface AgentCard {
  role: string;
  description: string;
  tier: ModelTier;
  tools: string[];
  stackLayers: string[];
  capabilities: string[];
  writes: string[];
  preload?: PreloadChoice[];
  body: string;
}

function asTier(v: unknown, fallback: ModelTier = 'sonnet'): ModelTier {
  return v === 'opus' || v === 'sonnet' || v === 'haiku' ? v : fallback;
}

function asRuntime(v: unknown, fallback: RuntimeId = 'claude-code'): RuntimeId {
  const s = asString(v);
  return (RUNTIMES as readonly string[]).includes(s) ? (s as RuntimeId) : fallback;
}

const workingTool = (runtime: RuntimeId) => aiTools(null).find((t) => t.id === runtime && t.works);

/** A model of this tool, or one of its versions: the one named, else the one the tool suggests (Claude Code: the fallback tier). */
function asModel(runtime: RuntimeId, v: unknown, fallback: ModelTier): string {
  const id = asString(v);
  const tool = workingTool(runtime);
  if (aiModelOf(tool, id)) return id;
  const models = runtime === 'claude-code' ? [] : (tool?.models ?? []);
  if (models.length) return (models.find((m) => m.suggested) ?? models[0]!).id;
  return asTier(v, fallback);
}

/** The effort named, when the model takes it; undefined leaves it to the tool. */
function asEffort(runtime: RuntimeId, model: string, v: unknown): string | undefined {
  const effort = asString(v);
  return effort && aiModelOf(workingTool(runtime), model)?.efforts.includes(effort) ? effort : undefined;
}

/** Parse an agent card (YAML frontmatter between --- lines, then a Markdown body). */
export function parseCard(text: string, file = 'card'): AgentCard {
  const m = text.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`agent card has no frontmatter: ${file}`);
  const meta = asRecord(parseYaml(m[1] ?? ''));
  const role = asString(meta.role);
  if (!role) throw new Error(`agent card has no role: ${file}`);
  return {
    role,
    description: asString(meta.description),
    tier: asTier(meta.tier),
    tools: asStringList(meta.tools),
    stackLayers: asStringList(meta.stack_layers),
    capabilities: asStringList(meta.capabilities),
    writes: asStringList(meta.writes),
    ...(meta.preload ? { preload: parsePreload(meta.preload) } : {}),
    body: (m[2] ?? '').trim(),
  };
}

function parsePreload(v: unknown): PreloadChoice[] {
  return asArray(v).map((p): PreloadChoice => {
    const r = asRecord(p);
    return isRecord(p) ? { skill: asString(r.skill), ...(r.when === 'rtl_ui' ? { when: 'rtl_ui' } : {}) } : { skill: asString(p) };
  }).filter((p) => p.skill);
}

/** Folder of a template by id; throws when unknown. */
export function templateDir(template: string): string {
  const dir = path.join(templatesDir(), template);
  if (!fs.existsSync(path.join(dir, 'departments.yaml'))) throw new Error(`unknown company template "${template}" (templates: ${listTemplates().join(', ')})`);
  return dir;
}

/** Ids of the templates that ship with Deir. */
export function listTemplates(): string[] {
  return fs.readdirSync(templatesDir()).filter((d) => fs.existsSync(path.join(templatesDir(), d, 'departments.yaml')));
}

export { agentSlug };

/** Ids of the companies in DEIR_HOME. */
export function listCompanies(home: string = deirHome()): string[] {
  const dir = homePaths(home).companies;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'company.yaml'))).sort();
}

/** True when DEIR_HOME has this company. */
export function companyExists(org: string, home: string = deirHome()): boolean {
  return fs.existsSync(path.join(homePaths(home).company(org), 'company.yaml'));
}

/** Write company.yaml (copied from the template, with id and name set) and roster.yaml when missing. */
function writeScopeFiles(dir: string, id: string, name: string, template: string, extraHeader?: string): void {
  const tdir = templateDir(template);
  const companyFile = path.join(dir, 'company.yaml');
  if (!fs.existsSync(companyFile)) {
    const doc = YAML.parseDocument(readText(path.join(tdir, 'company.yaml')));
    doc.set('id', id);
    doc.set('name', name);
    doc.set('template', template);
    if (extraHeader) doc.commentBefore = [extraHeader, doc.commentBefore].filter(Boolean).join('\n');
    writeText(companyFile, doc.toString({ lineWidth: 0 }));
  }
  const rosterFile = path.join(dir, 'roster.yaml');
  if (!fs.existsSync(rosterFile)) {
    writeYaml(rosterFile, { agents: {} }, [
      'Changes to the template roster for this company only, by role id. Example:',
      '  agents:',
      '    code-reviewer: { name: Maat, tier: sonnet }',
      '    finance: { enabled: true }',
    ].join('\n'));
  }
}

/**
 * Create a company in DEIR_HOME from a template: company.yaml (copied from the template, with the
 * id and name set) and an empty roster.yaml for overrides. Existing files are left alone.
 */
export function createCompany(org: string, opts: { name?: string; template?: string }, home: string = deirHome()): void {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(org)) throw new Error(`company id must be lowercase letters, digits and dashes: "${org}"`);
  const template = opts.template ?? 'software-company';
  writeScopeFiles(homePaths(home).company(org), org, opts.name ?? org.charAt(0).toUpperCase() + org.slice(1), template);
}

/**
 * Create the workspace scope (DEIR_HOME/workspace/) for standalone projects when missing: company.yaml
 * (template and display name; its budget is never read) and an empty roster.yaml. Existing files are kept.
 */
export function ensureWorkspaceScope(opts: { template?: string } = {}, home: string = deirHome()): void {
  writeScopeFiles(
    homePaths(home).workspace,
    '',
    'Workspace',
    opts.template ?? 'software-company',
    'The workspace scope: roster, template and capabilities of standalone projects (projects with no organization).\nIts budget is never read: a standalone project has only its own budget (unlimited by default).',
  );
}

/**
 * Set an organization's budget in its company.yaml, keeping the file's comments. The old
 * per_*_daily_* keys are replaced. Throws for an invalid budget.
 */
export function setCompanyBudget(org: string, budget: BudgetPolicy, home: string = deirHome()): void {
  const problems = budgetProblems(budget);
  if (problems.length) throw new Error(problems.join('; '));
  const file = path.join(homePaths(home).company(org), 'company.yaml');
  if (!fs.existsSync(file)) throw new Error(`unknown company "${org}"`);
  const doc = YAML.parseDocument(readText(file));
  doc.set('budget', budgetToYaml(parseBudgetPolicy(budget).policy));
  writeText(file, doc.toString({ lineWidth: 0 }));
}

/** Load a company: its company.yaml, the template's departments and cards, and roster.yaml overrides. */
export function loadCompany(org: string, home: string = deirHome()): Company {
  const dir = homePaths(home).company(org);
  const file = path.join(dir, 'company.yaml');
  if (!fs.existsSync(file)) throw new Error(`unknown company "${org}" (no ${file}). Run "deir init --company ${org}".`);
  return loadCompanyAt(dir, org);
}

/**
 * The workspace scope that standalone projects use: DEIR_HOME/workspace/ (template, roster and capability
 * overrides), or the default template when that folder does not exist. Its id is "" and its budget is
 * always unlimited: a standalone project answers only to its own budget. `name` (usually the project's
 * name) is used when the workspace's company.yaml gives none.
 */
export function loadWorkspaceCompany(home: string = deirHome(), name?: string): Company {
  const dir = homePaths(home).workspace;
  const company = loadCompanyAt(dir, '', { standalone: true });
  const cfgName = asString(asRecord(readYaml(path.join(dir, 'company.yaml'), {})).name);
  return { ...company, id: '', name: cfgName && cfgName !== 'Workspace' ? cfgName : name ?? 'Workspace', standalone: true, budget: { mode: 'unlimited' } };
}

/** The company of a project: its organization, or the workspace scope when it has none (org null). */
export function loadScope(org: string | null, home: string = deirHome(), name?: string): Company {
  return org ? loadCompany(org, home) : loadWorkspaceCompany(home, name);
}

/** The organization id of a company, or null for the workspace scope of standalone projects. */
export function orgOf(company: Pick<Company, 'id' | 'standalone'>): string | null {
  return company.standalone || !company.id ? null : company.id;
}

function loadCompanyAt(dir: string, org: string, opts: { standalone?: boolean } = {}): Company {
  const file = path.join(dir, 'company.yaml');
  const cfg = asRecord(readYaml(file, {}));
  const template = asString(cfg.template, 'software-company');
  const tdir = templateDir(template);
  const roster = asRecord(asRecord(readYaml(path.join(dir, 'roster.yaml'), {})).agents);
  const langs = asRecord(cfg.languages);

  const departments: Department[] = [];
  for (const d of asArray(asRecord(readYaml(path.join(tdir, 'departments.yaml'))).departments)) {
    const dep = asRecord(d);
    const depId = asString(dep.id);
    const agents: AgentDef[] = [];
    for (const a of asArray(dep.agents)) {
      const entry = asRecord(a);
      const role = asString(entry.role);
      const over = isRecord(roster[role]) ? roster[role] : {};
      const card = parseCard(readText(path.join(tdir, 'agents', `${role}.md`)), `${role}.md`);
      const name = asString(over.name, asString(entry.name, role));
      const deirRuntime = asRuntime(entry.runtime);
      const runtime = asRuntime(over.runtime, deirRuntime);
      const tier = asModel(runtime, over.tier, card.tier);
      const effort = asEffort(runtime, tier, over.effort);
      agents.push({
        role,
        name,
        slug: agentSlug(name),
        department: depId,
        description: card.description,
        tier,
        ...(effort ? { effort } : {}),
        tools: card.tools,
        stackLayers: card.stackLayers,
        capabilities: card.capabilities,
        writes: card.writes,
        ...(card.preload ? { preload: card.preload } : {}),
        runtime,
        enabled: asBool(over.enabled, asBool(entry.enabled, true)),
        perRelease: asBool(entry.per_release, false),
        body: card.body,
        ...(over.enabled === false ? { scopeOff: true } : {}),
        ...(over.runtime !== undefined || over.tier !== undefined || over.effort !== undefined ? { deirChoice: { runtime: deirRuntime, tier: card.tier } } : {}),
      });
    }
    departments.push({ id: depId, name: asString(dep.name, depId), agents });
  }
  for (const d of readOrgDepartments(dir)) if (!departments.some((x) => x.id === d.id)) departments.push({ ...d, custom: true, agents: [] });
  const customProblems = addCustomAgents(dir, tdir, departments);

  const budget = opts.standalone ? { policy: { mode: 'unlimited' as const }, legacy: false } : parseBudgetPolicy(cfg.budget);
  return {
    id: opts.standalone ? '' : asString(cfg.id, org),
    name: asString(cfg.name, org),
    template,
    approvers: asStringList(cfg.approvers),
    languages: { docs: asString(langs.docs, 'en'), ui: asStringList(langs.ui), chat: asString(langs.chat, 'en') },
    budget: budget.policy,
    ...(budget.legacy ? { budgetLegacy: true } : {}),
    ...(opts.standalone ? { standalone: true } : {}),
    prices: ownPrices(cfg.prices),
    departments,
    ...(customProblems.length ? { customAgentProblems: customProblems } : {}),
    dir,
  };
}

/** Capability ids of a scope: its template's, and the ones the scope's own capabilities.yaml adds. */
export function scopeCapabilityIds(scopeDir: string, template: string): string[] {
  const ids = new Set<string>();
  for (const f of [path.join(templateDir(template), 'capabilities.yaml'), path.join(scopeDir, 'capabilities.yaml')]) {
    for (const id of Object.keys(asRecord(asRecord(readYaml(f, {})).capabilities))) ids.add(id);
  }
  return [...ids].sort();
}

/**
 * Add the scope's custom agents (DEIR_HOME/.../agents/<role>.md) to its departments: each joins the
 * department its file names; one saved before departments were asked for, in a last group "Custom". Files that fail the checks are skipped
 * and returned.
 */
function addCustomAgents(dir: string, tdir: string, departments: Department[]): CustomAgentProblem[] {
  const builtIn = departments.flatMap((d) => d.agents);
  const template = path.basename(tdir);
  const { agents, problems } = loadCustomAgentFiles(dir, {
    departments: departments.map((d) => d.id),
    capabilities: scopeCapabilityIds(dir, template),
    takenRoles: builtIn.map((a) => a.role),
    takenSlugs: builtIn.map((a) => a.slug),
  });
  for (const c of agents) {
    let dep = departments.find((d) => d.id === c.department);
    if (!dep) {
      dep = { id: CUSTOM_DEPARTMENT, name: 'Custom', agents: [] };
      departments.push(dep);
    }
    dep.agents.push({
      role: c.role,
      name: c.name,
      slug: agentSlug(c.name),
      department: dep.id,
      description: c.description,
      tier: c.tier,
      ...(c.effort ? { effort: c.effort } : {}),
      tools: c.tools,
      stackLayers: c.stackLayers,
      capabilities: c.capabilities,
      writes: c.writes,
      runtime: c.runtime,
      enabled: c.enabled,
      perRelease: false,
      body: c.body,
      custom: true,
      ...(c.enabled ? {} : { scopeOff: true }),
      ...(c.disallowedTools.length ? { disallowedTools: c.disallowedTools } : {}),
      ...(c.permissionMode !== 'default' ? { permissionMode: c.permissionMode } : {}),
    });
  }
  return problems;
}

/** Every agent of the company, in department order. */
export function allAgents(company: Company): AgentDef[] {
  return company.departments.flatMap((d) => d.agents);
}

/** Agents that are switched on. */
export function enabledAgents(company: Company): AgentDef[] {
  return allAgents(company).filter((a) => a.enabled);
}

/** Find an agent by role id, slug or display name (case-insensitive). */
export function findAgent(company: Company, key: string): AgentDef | undefined {
  const k = key.toLowerCase();
  return allAgents(company).find((a) => a.role === k || a.slug === k || a.name.toLowerCase() === k);
}
