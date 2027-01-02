// Projects: the registry in DEIR_HOME/companies/<org>/projects.yaml (DEIR_HOME/workspace/projects.yaml for
// standalone projects, which belong to no organization) and each repo's .deir/project.yaml.
import { describeGuard, guardPolicy, parseLocalGuard, type GuardConfig, type GuardDescription, type GuardPolicy } from './guard-config.js';
import fs from 'node:fs';
import path from 'node:path';
import { deirHome, findProjectRoot, homePaths, projectPaths } from './paths.js';
import { homeDb, projectKey, type Database } from './db/database.js';
import { mainCloneOf } from './git-worktree.js';
import { importOnce } from './db/legacy-import.js';
import { parseYaml, readJson, readYaml, writeText, writeYaml } from './util/fs.js';
import { asBool, asRecord, asString, asStringList, isRecord, optString } from './util/coerce.js';
import { normalizeStack } from './stacks.js';
import { budgetProblems, budgetToYaml, parseBudgetPolicy } from './budget-policy.js';
import { parseProjectPath, resolveProjectPath } from './ospath.js';
import { parseSkillChoices } from './skill-choices.js';
import type { BudgetPolicy, Company, LaneConfig, Project, ProjectConfig, ProjectEntry, ProjectPhase, ProjectStatus, RuntimeId, Stack, WorkKind } from './types.js';
import { PROJECT_STATUSES, RUNTIMES, WORK_KINDS } from './types.js';
import { companyExists, ensureWorkspaceScope, loadScope } from './company.js';

/** Lanes every project allows unless its project.yaml says otherwise. */
export const DEFAULT_ALLOWED_LANES = ['full', 'fix', 'docs', 'design', 'release'] as const;

/** The default lane for each kind of work item. */
export const DEFAULT_LANE_FOR: Readonly<Record<WorkKind, string>> = { feature: 'full', fix: 'fix', docs: 'docs', design: 'design' };

/** A fresh lane config; `featureLane` replaces the lane of feature requests (the old single `lane:`). */
export function defaultLanes(featureLane = 'full'): LaneConfig {
  const allowed: string[] = [...DEFAULT_ALLOWED_LANES];
  if (!allowed.includes(featureLane)) allowed.push(featureLane);
  return { allowed, default_for: { ...DEFAULT_LANE_FOR, feature: featureLane } };
}

/**
 * Read `lanes:` of project.yaml. A project.yaml written before lanes per item (a single `lane:`) keeps
 * that lane for feature requests. Every default lane is added to `allowed`.
 */
export function parseLanes(v: unknown, legacyLane?: string): LaneConfig {
  const r = asRecord(v);
  const base = defaultLanes(legacyLane || 'full');
  const allowed = asStringList(r.allowed);
  const df = asRecord(r.default_for);
  const default_for = { ...base.default_for };
  for (const k of WORK_KINDS) {
    const lane = asString(df[k]);
    if (lane) default_for[k] = lane;
  }
  const out = allowed.length ? [...new Set(allowed)] : base.allowed;
  for (const lane of Object.values(default_for)) if (!out.includes(lane)) out.push(lane);
  return { allowed: out, default_for };
}

/** The lane for a kind of work item in this project. */
export function laneFor(project: Pick<ProjectConfig, 'lanes'>, kind: WorkKind): string {
  return project.lanes.default_for[kind] ?? DEFAULT_LANE_FOR[kind];
}

/** Throw unless the project allows this lane. */
export function assertLaneAllowed(project: Pick<ProjectConfig, 'lanes' | 'id'>, lane: string): void {
  if (!project.lanes.allowed.includes(lane)) {
    throw new Error(`lane "${lane}" is not allowed in project ${project.id} (allowed: ${project.lanes.allowed.join(', ')})`);
  }
}

/** The registry file of an organization, or of the workspace scope (standalone projects) when org is null. */
function registryFile(org: string | null, home: string): string {
  return path.join(org ? homePaths(home).company(org) : homePaths(home).workspace, 'projects.yaml');
}

const REGISTRY_HEADER =
  'Projects of this company: id -> name, repo path as given (empty until cloned) and its normalized form, and, from a workspace file, url, status, notes, declared stack and budget.';
const WORKSPACE_REGISTRY_HEADER =
  'Standalone projects (no organization): id -> name, repo path as given (empty until cloned) and its normalized form, url, status, notes, declared stack and budget.';

function writeRegistry(org: string | null, home: string, projects: Record<string, unknown>): void {
  if (!org) ensureWorkspaceScope({}, home);
  writeYaml(registryFile(org, home), { projects }, org ? REGISTRY_HEADER : WORKSPACE_REGISTRY_HEADER);
}

/** Every scope that can hold projects: each organization, then null (the standalone projects). */
export function allScopes(home: string = deirHome(), companies?: string[]): (string | null)[] {
  const orgs = companies ?? (fs.existsSync(homePaths(home).companies)
    ? fs.readdirSync(homePaths(home).companies).filter((d) => companyExists(d, home)).sort()
    : []);
  return [...orgs, null];
}

/** Read one registry entry (stored fields only, plus the computed `cloned`). */
function entryFrom(id: string, v: unknown): ProjectEntry {
  const e = asRecord(v);
  const entry: ProjectEntry = { id, name: asString(e.name, id), path: asString(e.path) };
  if (entry.path) {
    entry.path_normalized = asString(e.path_normalized) || parseProjectPath(entry.path).normalized;
    entry.local_path = resolveProjectPath(entry.path);
  }
  const url = optString(e.url);
  const status = asString(e.status);
  const notes = optString(e.notes);
  if (url) entry.url = url;
  if ((PROJECT_STATUSES as readonly string[]).includes(status)) entry.status = status as ProjectStatus;
  if (notes) entry.notes = notes;
  if (isRecord(e.stack)) {
    const stack = normalizeStack(e.stack);
    const declared = Object.fromEntries(Object.entries(stack).filter(([, ids]) => ids.length)) as Partial<Stack>;
    if (Object.keys(declared).length) entry.stack = declared;
  }
  if (isRecord(e.budget) && !budgetProblems(e.budget).length) entry.budget = parseBudgetPolicy(e.budget).policy;
  const local = entry.local_path ?? '';
  entry.cloned = local !== '' && path.isAbsolute(local) && fs.existsSync(local);
  return entry;
}

/** Projects registered for a company, or the standalone projects when org is null. */
export function listProjects(org: string | null, home: string = deirHome()): ProjectEntry[] {
  const projects = asRecord(asRecord(readYaml(registryFile(org, home), {})).projects);
  return Object.entries(projects).map(([id, v]) => entryFrom(id, v));
}

/**
 * Add or update a project in its company's registry. Fields of `entry` that are set win; fields it
 * leaves out keep their stored value (so "deir init" keeps a URL from a workspace file, and an import
 * keeps the path "deir init" wrote). Returns true when the file changed.
 */
export function registerProject(org: string | null, entry: Partial<ProjectEntry> & { id: string }, home: string = deirHome()): boolean {
  const file = registryFile(org, home);
  const doc = asRecord(readYaml(file, {}));
  const projects = asRecord(doc.projects);
  const before = asRecord(projects[entry.id]);
  const next: Record<string, unknown> = { ...before };
  next.name = entry.name || asString(before.name, entry.id);
  if (entry.path) {
    next.path = entry.path;
    next.path_normalized = parseProjectPath(entry.path).normalized;
  } else if (next.path === undefined) next.path = '';
  if (entry.url) next.url = entry.url;
  if (entry.status) next.status = entry.status;
  if (entry.notes) next.notes = entry.notes;
  if (entry.stack && Object.keys(entry.stack).length) next.stack = entry.stack;
  if (entry.budget) next.budget = budgetToYaml(entry.budget);
  if (JSON.stringify(before) === JSON.stringify(next) && fs.existsSync(file)) return false;
  projects[entry.id] = next;
  writeRegistry(org, home, projects);
  return true;
}

/** Set (or, with undefined, remove) a project's budget in the DEIR_HOME registry. */
export function setProjectBudget(org: string | null, id: string, budget: BudgetPolicy | undefined, home: string = deirHome()): void {
  if (budget) {
    const problems = budgetProblems(budget);
    if (problems.length) throw new Error(problems.join('; '));
  }
  const file = registryFile(org, home);
  const doc = asRecord(readYaml(file, {}));
  const projects = asRecord(doc.projects);
  if (!isRecord(projects[id])) throw new Error(`no project ${org ?? '(standalone)'}/${id} in ${file}`);
  const entry = asRecord(projects[id]);
  if (budget) entry.budget = budgetToYaml(parseBudgetPolicy(budget).policy);
  else delete entry.budget;
  projects[id] = entry;
  writeRegistry(org, home, projects);
}

/** Find a registered project by company (null: standalone) and id. */
export function findProjectEntry(org: string | null, id: string, home: string = deirHome()): ProjectEntry | undefined {
  return listProjects(org, home).find((p) => p.id === id);
}

/** Every scope (organizations, then standalone as null) that has a project with this id. */
export function scopesOfProject(id: string, home: string = deirHome()): (string | null)[] {
  return allScopes(home).filter((org) => findProjectEntry(org, id, home));
}

/** What moving a project did. */
export interface MoveResult {
  id: string;
  from: string | null;
  to: string | null;
  entry: ProjectEntry;
  /** The repo's root when it is cloned and has .deir/project.yaml (its config was updated). */
  root?: string;
}

/**
 * Move a project between scopes: into an organization, out of one (to: null, standalone), or from one
 * organization to another. The registry entry moves with every stored field (path, url, status, notes,
 * declared stack, budget), and a cloned, initialized repo gets the new organization in .deir/project.yaml.
 * Memberships are the caller's business (see moveProjectMembers). Throws when the project is not in
 * `from`, the target organization does not exist, or the target already has a project with this id.
 */
export function moveProject(id: string, from: string | null, to: string | null, home: string = deirHome()): MoveResult {
  if (from === to) throw new Error(`project ${id} is already ${to ? `in ${to}` : 'standalone'}`);
  if (to && !companyExists(to, home)) throw new Error(`unknown organization "${to}"`);
  const src = asRecord(asRecord(readYaml(registryFile(from, home), {})).projects);
  if (!isRecord(src[id])) throw new Error(`no project ${id} ${from ? `in ${from}` : 'among the standalone projects'}`);
  const dstFile = registryFile(to, home);
  const dst = asRecord(asRecord(readYaml(dstFile, {})).projects);
  if (isRecord(dst[id])) throw new Error(`${to ?? 'the workspace'} already has a project "${id}"`);
  dst[id] = src[id];
  writeRegistry(to, home, dst);
  delete src[id];
  writeRegistry(from, home, src);
  const entry = entryFrom(id, dst[id]);
  const result: MoveResult = { id, from, to, entry };
  const root = entry.cloned ? entry.local_path : undefined;
  if (root && fs.existsSync(projectPaths(root).config)) {
    const project = loadProject(root);
    if (project.id === id) {
      saveProject({ ...project, company: to });
      result.root = root;
    }
  }
  return result;
}

function parseRuntimes(v: unknown): RuntimeId[] {
  const list = asStringList(v).filter((r): r is RuntimeId => (RUNTIMES as readonly string[]).includes(r));
  return list.length ? list : ['claude-code'];
}

/** The guard: block as written; guardPolicy() checks it, so the hook fails closed on a mistake. */
function parseGuard(v: Record<string, unknown>): GuardConfig {
  const g: GuardConfig = {};
  if (Array.isArray(v.protected_branches)) g.protected_branches = asStringList(v.protected_branches);
  if (Array.isArray(v.block)) g.block = asStringList(v.block);
  if (Array.isArray(v.allow)) g.allow = asStringList(v.allow);
  if (Array.isArray(v.extra)) g.extra = v.extra.map((e) => ({ pattern: asString(asRecord(e).pattern), why: asString(asRecord(e).why) }));
  return g;
}

/** Read .deir/project.yaml of a repo. */
export function loadProject(root: string): Project {
  const file = projectPaths(root).config;
  if (!fs.existsSync(file)) throw new Error(`no .deir/project.yaml in ${root}. Run "deir init" first.`);
  const cfg = asRecord(readYaml(file));
  const status: ProjectPhase = cfg.status === 'new' ? 'new' : 'active';
  const project: Project = {
    root,
    company: asString(cfg.company) || null,
    id: asString(cfg.id),
    name: asString(cfg.name, asString(cfg.id)),
    status,
    stack: normalizeStack(cfg.stack),
    has_ui: asBool(cfg.has_ui, false),
    lanes: parseLanes(cfg.lanes, optString(cfg.lane)),
    runtimes: parseRuntimes(cfg.runtimes),
  };
  if (Array.isArray(cfg.agents)) project.agents = asStringList(cfg.agents);
  const flows = asRecord(cfg.flows);
  const fl: NonNullable<Project['flows']> = {};
  for (const k of ['feature', 'fix'] as const) {
    const v = flows[k];
    if (v === 'deir' || v === 'repo' || v === 'merge') fl[k] = v;
  }
  if (Object.keys(fl).length) project.flows = fl;
  Object.assign(project, parseSkillChoices(cfg));
  const declined = asStringList(cfg.skills_declined).map((n) => n.trim()).filter(Boolean);
  if (declined.length) project.skills_declined = [...new Set(declined)];
  const optionalCaps = asStringList(cfg.optional_capabilities).map((c) => c.trim()).filter(Boolean);
  if (optionalCaps.length) project.optional_capabilities = [...new Set(optionalCaps)];
  const optionalOff = asStringList(cfg.optional_capabilities_off).map((c) => c.trim()).filter((c) => c && !optionalCaps.includes(c));
  if (optionalOff.length) project.optional_capabilities_off = [...new Set(optionalOff)];
  const deps = Object.entries(asRecord(cfg.departments)).filter(([, v]) => typeof v === 'boolean');
  if (deps.length) project.departments = Object.fromEntries(deps) as Record<string, boolean>;
  const left = Object.entries(asRecord(cfg.agents_off)).map(([d, v]) => [d, asStringList(v)] as const).filter(([, v]) => v.length);
  if (left.length) project.agents_off = Object.fromEntries(left);
  const ui = asStringList(asRecord(cfg.languages).ui).map((l) => l.trim().toLowerCase()).filter(Boolean);
  if (ui.length) project.languages = { ui };
  if (cfg.git_exclude === true) project.git_exclude = true;
  const preview = optString(cfg.preview);
  if (preview && /^https?:\/\//.test(preview)) project.preview = preview;
  if (Array.isArray(cfg.heavy)) project.heavy = asStringList(cfg.heavy).map((h) => h.trim()).filter(Boolean);
  // A path on this machine: .deir/local.yaml (never committed) wins over the old place in project.yaml.
  const heavyLock = optString(readLocalFile(root).heavy_lock) ?? optString(cfg.heavy_lock);
  if (heavyLock && path.isAbsolute(heavyLock)) project.heavy_lock = heavyLock;
  if (cfg.tests === 'none' || cfg.tests === 'present') project.tests = cfg.tests;
  if (isRecord(cfg.guard)) project.guard = parseGuard(cfg.guard);
  // Without a reason it is no exception.
  const allowed = Object.entries(asRecord(cfg.type_limits_allowed)).map(([k, v]) => [k, asRecord(v)] as const).filter(([, v]) => optString(v.reason)?.trim());
  if (allowed.length) project.type_limits_allowed = Object.fromEntries(allowed.map(([k, v]) => [k, { reason: asString(v.reason).trim(), by: asString(v.by), at: asString(v.at) }]));
  if (asRecord(cfg.stack).proposed_by === 'architect') project.stack_proposed_by = 'architect';
  if (isRecord(cfg.budget)) {
    const b = parseBudgetPolicy(cfg.budget);
    if (b.legacy) project.budgetLegacy = true;
    else project.budget = b.policy;
  }
  return project;
}

/**
 * .deir/local.yaml as written ({} when there is none). It may hold guard rules, so a file that cannot be read
 * or is not a list of settings throws instead of counting as empty.
 */
function readLocalFile(root: string): Record<string, unknown> {
  const file = projectPaths(root).localConfig;
  let value: unknown;
  try {
    value = parseYaml(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`.deir/local.yaml cannot be read (${e instanceof Error ? e.message : String(e)})`);
  }
  if (value !== null && !isRecord(value)) throw new Error('.deir/local.yaml is not a list of settings (name: value)');
  return asRecord(value);
}

/**
 * Where this computer's guard rules are kept: the project's own folder or, in a linked worktree, the same
 * folder of the main clone, so one file covers every worktree.
 */
function localGuardRoot(root: string): string {
  const main = mainCloneOf(root);
  if (!main) return root;
  let top = path.resolve(root);
  while (!fs.existsSync(path.join(top, '.git'))) top = path.dirname(top);
  return path.join(main, path.relative(top, path.resolve(root)));
}

/** This computer's guard rules: the main clone's and, in a worktree with a .deir of its own, that one's too. */
export function localGuard(root: string): GuardConfig | undefined {
  const blocks = [...new Set([localGuardRoot(root), path.resolve(root)])].map((r) => parseLocalGuard(readLocalFile(r).guard)).filter((g) => g !== undefined);
  if (blocks.length < 2) return blocks[0];
  const all: GuardConfig = {};
  for (const k of ['protected_branches', 'block', 'allow'] as const) all[k] = [...new Set(blocks.flatMap((g) => g[k] ?? []))];
  // One file may allow what the other blocks; an allow has no effect here, so it is no contradiction.
  all.allow = all.allow?.filter((id) => !all.block?.includes(id));
  all.extra = blocks.flatMap((g) => g.extra ?? []);
  return all;
}

/** The guard policy of a project: Deir's defaults, the team's block, this computer's block. Throws on a mistake. */
export function projectGuard(project: Pick<Project, 'root' | 'guard'>): GuardPolicy {
  return guardPolicy(project.guard, localGuard(project.root));
}

/** The same policy for `deir guard show`, `deir sync` and the dashboard; a mistake is in `error`. */
export function describeProjectGuard(project: Pick<Project, 'root' | 'guard'>): GuardDescription {
  return describeGuard(project.guard, () => localGuard(project.root));
}

/** Settings of this machine only, in .deir/local.yaml (never committed). */
export interface LocalConfig {
  /** The repo's own heavy lock file on this machine (an absolute path); Deir takes it too, so both flows share one lock. */
  heavy_lock?: string;
}

/** Write .deir/local.yaml (removed when it holds nothing). Its guard: block is kept as it is: setLocalGuard changes it. */
export function saveLocalConfig(root: string, local: LocalConfig): void {
  writeLocalFile(root, { heavy_lock: local.heavy_lock, guard: readLocalFile(root).guard });
}

function writeLocalFile(root: string, values: { heavy_lock?: unknown; guard?: unknown }): void {
  const file = projectPaths(root).localConfig;
  const data: Record<string, unknown> = {};
  if (values.heavy_lock) data.heavy_lock = values.heavy_lock;
  if (values.guard !== undefined && values.guard !== null) data.guard = values.guard;
  if (!Object.keys(data).length) {
    fs.rmSync(file, { force: true });
    return;
  }
  writeYaml(file, data, [
    'Deir settings of this machine only (paths on this laptop). Never committed: .deir/.gitignore keeps it out of git.',
    "heavy_lock (optional): the repo's own heavy lock file (absolute path); Deir takes it too, so both flows share one lock.",
    'guard (optional, "deir guard set --local"): protected_branches, block and extra, added to the rules in project.yaml. They can only be stricter.',
  ].join('\n'));
}

/** Write .deir/project.yaml. */
export function saveProject(project: ProjectConfig & { root: string }): void {
  const { root, ...cfg } = project;
  const data: Record<string, unknown> = {
    company: cfg.company ?? null,
    id: cfg.id,
    name: cfg.name,
    status: cfg.status,
    stack: cfg.stack_proposed_by ? { proposed_by: cfg.stack_proposed_by, ...cfg.stack } : cfg.stack,
    has_ui: cfg.has_ui,
    lanes: cfg.lanes,
    runtimes: cfg.runtimes,
  };
  if (cfg.agents) data.agents = cfg.agents;
  if (cfg.departments && Object.keys(cfg.departments).length) data.departments = cfg.departments;
  if (cfg.agents_off && Object.keys(cfg.agents_off).length) data.agents_off = cfg.agents_off;
  if (cfg.flows && Object.keys(cfg.flows).length) data.flows = cfg.flows;
  if (cfg.skill_sources && Object.keys(cfg.skill_sources).length) data.skill_sources = cfg.skill_sources;
  if (cfg.agent_skills && Object.keys(cfg.agent_skills).length) data.agent_skills = cfg.agent_skills;
  if (cfg.skills_declined?.length) data.skills_declined = cfg.skills_declined;
  if (cfg.optional_capabilities?.length) data.optional_capabilities = cfg.optional_capabilities;
  if (cfg.optional_capabilities_off?.length) data.optional_capabilities_off = cfg.optional_capabilities_off;
  if (cfg.languages) data.languages = cfg.languages;
  if (cfg.git_exclude) data.git_exclude = true;
  if (cfg.preview) data.preview = cfg.preview;
  if (cfg.heavy) data.heavy = cfg.heavy;
  // Machine paths never go in project.yaml (it may be committed): they live in .deir/local.yaml.
  saveLocalConfig(root, { heavy_lock: cfg.heavy_lock });
  if (cfg.tests) data.tests = cfg.tests;
  if (cfg.guard) data.guard = cfg.guard;
  if (cfg.type_limits_allowed && Object.keys(cfg.type_limits_allowed).length) data.type_limits_allowed = cfg.type_limits_allowed;
  if (cfg.budget) data.budget = budgetToYaml(cfg.budget);
  writeYaml(
    projectPaths(root).config,
    data,
    [
      'Deir project config. Only deir writes it ("deir init", "deir stack set|detect --merge", a "stack" approval, "deir project move").',
      'company: the organization, or null for a standalone project (workspace level).',
      'Stack ids come from data/stacks.yaml; "deir sync" re-renders agents after a change.',
      'status: new (no code yet: the architect proposes a stack, the human approves it in chat) or active.',
      'lanes: the lanes this project allows and the default lane per kind of work item (feature, fix, docs, design).',
      'agents: the roles staffed here, chosen from the stack ("deir init", "deir staff"); other roster agents are off for this project.',
      'departments (optional): departments switched on or off for this project, e.g. { marketing: true } ("deir staff enable marketing").',
      'agents_off (optional): roles left out of a department switched on here, e.g. { marketing: [marketer] } ("deir staff remove marketer").',
      'flows (optional): per flow (feature, fix) when the repo has its own: deir, repo or merge ("deir flow use"). Absent: merge.',
      'skill_sources (optional): per capability, where the repo has skills of its own: repo (only those), catalog (only Deir\'s) or both (the default).',
      'agent_skills (optional): per role, the skills it starts with, in order, e.g. { backend-builder: [our-api-rules] }. At most three load.',
      'skills_declined (optional): skills of the catalog you do not want here ("deir skills decline"): never offered again.',
      'optional_capabilities (optional): optional capabilities switched on here, e.g. [terse-output] ("deir cap on").',
      'optional_capabilities_off (optional): optional capabilities switched off here, e.g. [lean-build] ("deir cap off"). lean-build and lean-review are on unless listed here.',
      'languages (optional): the languages of its screens when they are not the organization\'s, e.g. { ui: [ar, en] }.',
      'git_exclude (optional): true in a team repo: Deir lists its own files in .git/info/exclude (local, never committed).',
      'preview (optional): a preview link template per feature, {slug} {branch} {branch_slug}, e.g. https://{branch_slug}.preview.example.com.',
      'heavy (optional): the commands that run one session at a time under the heavy lock (deir heavy run). Absent: the defaults; [] switches it off.',
      'type_limits_allowed (optional): limits for what is measured on a design that the owner lets this project go over, each with the reason ("deir design allow").',
      'budget (optional): { mode: unlimited } or { mode: limited, monthly_usd: 50, daily_usd: 5 }.',
      'guard (optional, "deir guard set"; the whole team gets it when this file is committed): protected_branches (absent: main, master; [] for none), block and allow',
      '  (rule ids: force-push, reset-hard, discard, deploy on by default; stash, pr-merge off), and extra:',
      '  [{ pattern: <regex on the command line>, why: <text> }]. Absent: Deir\'s defaults.',
    ].join('\n'),
  );
}

/**
 * Set a project's guard: block (undefined: back to Deir's defaults). Checked first: a mistake throws and
 * nothing is written.
 */
export function setProjectGuard(root: string, guard: GuardConfig | undefined): Project {
  if (guard) guardPolicy(guard);
  const project = loadProject(root);
  const next: Project = { ...project };
  if (guard) next.guard = guard;
  else delete next.guard;
  saveProject(next);
  return loadProject(root);
}

/** This computer's own guard: block, where setLocalGuard writes it. */
export function readLocalGuard(root: string): GuardConfig | undefined {
  return parseLocalGuard(readLocalFile(localGuardRoot(root)).guard);
}

/**
 * Set this computer's guard: block in .deir/local.yaml (undefined removes it). It only adds to the team's
 * rules, so it holds no `allow`. Checked first: a mistake throws and nothing is written.
 */
export function setLocalGuard(root: string, guard: Omit<GuardConfig, 'allow'> | undefined): void {
  const at = localGuardRoot(root);
  if (guard) guardPolicy(undefined, parseLocalGuard(guard));
  // An older .deir/.gitignore may not list local.yaml yet.
  writeDeirGitignore(at);
  writeLocalFile(at, { heavy_lock: readLocalFile(at).heavy_lock, guard });
}

/** The project of a repo together with its company. */
export interface ProjectContext {
  home: string;
  project: Project;
  company: Company;
}

/** Load the project around `cwd` (walking up) and its company. Throws when there is none. */
export function loadContext(cwd: string = process.cwd(), home: string = deirHome()): ProjectContext {
  const root = findProjectRoot(cwd);
  if (!root) throw new Error('no .deir/project.yaml here or above. Run "deir init" in the project root first.');
  const project = loadProject(root);
  return { home, project, company: staffedCompany(loadScope(project.company, home, project.name), project.agents, project.departments, project.agents_off) };
}

/**
 * A project's own switch of a department; undefined when it has none. Quality & Operations was part of
 * Engineering: a project that switched Engineering keeps its choice there.
 */
export function departmentSwitch(departments: Record<string, boolean> | undefined, id: string): boolean | undefined {
  return departments?.[id] ?? (id === 'quality' ? departments?.engineering : undefined);
}

/**
 * The roster as one project sees it: agents not staffed on the project are switched off, and so are
 * per-release departments (marketing) unless the project switches them on. A department set to true or
 * false wins over both (never over an agent the organization switched off), and a department that is on leaves out its roles in `off`. No list and no
 * departments = the whole roster.
 */
export function staffedCompany(company: Company, staff: string[] | undefined, departments?: Record<string, boolean>, off?: Record<string, string[]>): Company {
  if (!staff && !departments) return company;
  const on = staff ? new Set(staff) : null;
  const pick = (a: Company['departments'][number]['agents'][number]) => {
    if (a.scopeOff) return a;
    const dep = departmentSwitch(departments, a.department);
    if (dep === true && off?.[a.department]?.includes(a.role)) return { ...a, enabled: false, unstaffed: true };
    if (dep === true) return { ...a, enabled: true };
    if (dep === false) return a.enabled ? { ...a, enabled: false, unstaffed: true } : a;
    if (!on || !a.enabled) return a;
    // A staffed project leaves per-release departments (marketing) off until the human switches them on.
    if (a.perRelease) return { ...a, enabled: false, unstaffed: true };
    return on.has(a.role) ? a : { ...a, enabled: false, unstaffed: true };
  };
  return { ...company, departments: company.departments.map((d) => ({ ...d, agents: d.agents.map(pick) })) };
}

/** Like loadContext, but null when the folder is not a Deir project. */
export function tryLoadContext(cwd: string = process.cwd(), home: string = deirHome()): ProjectContext | null {
  return findProjectRoot(cwd) ? loadContext(cwd, home) : null;
}

/**
 * Every registered project of the given scopes (organization ids; null for the standalone projects)
 * whose repo still has .deir/project.yaml.
 */
export function allProjectRoots(home: string, scopes: (string | null)[]): { org: string | null; entry: ProjectEntry }[] {
  const out: { org: string | null; entry: ProjectEntry }[] = [];
  for (const org of scopes) {
    for (const entry of listProjects(org, home)) {
      // An entry with no local clone yet has an empty path; never resolve it against the cwd.
      if (entry.cloned && entry.local_path && fs.existsSync(projectPaths(entry.local_path).config)) out.push({ org, entry });
    }
  }
  return out;
}

const PUT_ACTIVE = `INSERT INTO active_features (project, feature, updated_at) VALUES (?, ?, ?)
  ON CONFLICT (project) DO UPDATE SET feature = excluded.feature, updated_at = excluded.updated_at`;

/** The active feature's database and key, with the old .deir/local/active.json imported once. */
function activeScope(root: string): { db: Database; project: string } {
  const db = homeDb(deirHome());
  const project = projectKey(root);
  importOnce(db, 'active_feature', project, projectPaths(root).active, (file) => {
    const feature = optString(asRecord(readJson(file, {})).feature);
    if (!feature) return 0;
    db.run(PUT_ACTIVE, project, feature, new Date().toISOString());
    return 1;
  });
  return { db, project };
}

/** The feature the session is working on (machine-local). */
export function activeFeature(root: string): string | undefined {
  const { db, project } = activeScope(root);
  return (db.get('SELECT feature FROM active_features WHERE project = ?', project) as { feature: string } | undefined)?.feature;
}

/** Set the active feature. */
export function setActiveFeature(root: string, slug: string): void {
  const { db, project } = activeScope(root);
  db.run(PUT_ACTIVE, project, slug, new Date().toISOString());
}

/** Write the .deir/.gitignore that keeps machine-local files out of git. */
export function writeDeirGitignore(root: string): void {
  writeText(path.join(projectPaths(root).dir, '.gitignore'), deirGitignore());
}

/** Pictures, videos and traces of a work item: never in git (pictures.ts). */
export const PICTURE_TYPES: readonly string[] = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'webm', 'mp4', 'zip', 'har'];

/** The text of .deir/.gitignore. */
export function deirGitignore(): string {
  return (
    '# machine-local: settings and paths of this laptop, hook scripts with absolute paths, session state, the heavy lock\nlocal.yaml\nlocal/\ngithooks/\nheavy.lock\n' +
      '# the state database lives in DEIR_HOME, never here; old state files kept after the one-time import\n*.db\n*.db-wal\n*.db-shm\n*.db-journal\n*.migrated-*\n' +
      `# pictures and recordings of work items: they can show real pages and data\n${PICTURE_TYPES.map((t) => `features/**/*.${t}`).join('\n')}\n`
  );
}
