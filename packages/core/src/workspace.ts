// Workspace files: a YAML list of organizations and their projects, imported into DEIR_HOME. A person
// keeps their real workspace file outside any public repo; docs/workspace.example.yaml shows the
// shape. Import is idempotent and makes no network calls: a project with only a URL is registered as
// "not cloned yet", and its stack is detected later, when "deir init" runs in a local clone.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { companyExists, createCompany } from './company.js';
import { deirHome, homePaths, projectPaths } from './paths.js';
import { listProjects, registerProject } from './project.js';
import { normalizeStack, stackProblems } from './stacks.js';
import { readText, writeText } from './util/fs.js';
import { asArray, asRecord, asString, isRecord, optString } from './util/coerce.js';
import { budgetProblems, budgetToYaml, parseBudgetPolicy } from './budget-policy.js';
import { parseProjectPath, resolveProjectPath } from './ospath.js';
import { PROJECT_STATUSES, type BudgetPolicy, type ProjectEntry, type ProjectStatus, type Stack } from './types.js';

/** One project of a workspace file. */
export interface WorkspaceProject {
  id: string;
  name: string;
  /** path: as written in the file, made absolute against the file's folder when it was relative. */
  repo: { path?: string; url?: string };
  stack?: Partial<Stack>;
  status: ProjectStatus;
  notes?: string;
  budget?: BudgetPolicy;
}

/** One organization of a workspace file. */
export interface WorkspaceOrg {
  id: string;
  name: string;
  git_owner?: string;
  budget?: BudgetPolicy;
  projects: WorkspaceProject[];
}

export interface Workspace {
  organizations: WorkspaceOrg[];
  /** Standalone projects: top-level `projects:`, at workspace level with no organization. */
  projects: WorkspaceProject[];
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * A repo path from a workspace file. Absolute paths in any OS form (C:\\x, C:/x, /mnt/c/x, /home/x) are
 * kept as given, so one file can list a Windows machine's paths (the registry stores the normalized
 * form beside it); ~ and relative paths are resolved against the file's folder.
 */
function expandPath(p: string, baseDir: string): string {
  const parsed = parseProjectPath(p);
  if (parsed.style === 'relative') return resolveProjectPath(p, { baseDir });
  return parsed.given;
}

/**
 * Parse and check one project of a workspace file (or of an office request). Problems are added to
 * `problems`, each prefixed with `where`; the project is returned either way.
 */
export function parseProjectSpec(raw: unknown, where: string, baseDir: string, problems: string[]): WorkspaceProject {
  const pr = asRecord(raw);
  const pid = asString(pr.id);
  if (!ID_RE.test(pid)) problems.push(`${where}: id must be lowercase letters, digits and dashes`);
  const repo = asRecord(pr.repo);
  const status = asString(pr.status, 'active');
  if (!(PROJECT_STATUSES as readonly string[]).includes(status)) problems.push(`${where}: status must be ${PROJECT_STATUSES.join(', ')}`);
  const project: WorkspaceProject = { id: pid, name: asString(pr.name, pid), repo: {}, status: status as ProjectStatus };
  const rpath = optString(repo.path);
  const url = optString(repo.url);
  if (rpath) project.repo.path = expandPath(rpath, baseDir);
  if (url) project.repo.url = url;
  if (pr.stack !== undefined) {
    if (!isRecord(pr.stack)) problems.push(`${where}: stack must be a map of layer -> ids`);
    else {
      const stack = normalizeStack(pr.stack);
      for (const bad of stackProblems(stack)) problems.push(`${where}: ${bad}`);
      const declared = Object.fromEntries(Object.entries(stack).filter(([, ids]) => ids.length)) as Partial<Stack>;
      if (Object.keys(declared).length) project.stack = declared;
    }
  }
  const notes = optString(pr.notes);
  if (notes) project.notes = notes.trim();
  if (pr.budget !== undefined) {
    const bad = budgetProblems(pr.budget);
    for (const b of bad) problems.push(`${where}: ${b}`);
    if (!bad.length) project.budget = parseBudgetPolicy(pr.budget).policy;
  }
  return project;
}

/**
 * Parse and check a workspace document. Throws one error listing every problem, so a bad file changes
 * nothing. Relative repo paths are resolved against `baseDir` (the folder of the file). Organizations
 * hold their projects; a top-level `projects:` list holds standalone projects (no organization).
 */
export function parseWorkspace(raw: unknown, baseDir: string = process.cwd()): Workspace {
  const problems: string[] = [];
  const orgs: WorkspaceOrg[] = [];
  const seenOrgs = new Set<string>();
  const doc = asRecord(raw);
  const list = asArray(doc.organizations);
  const top = asArray(doc.projects);
  if (doc.organizations !== undefined && !Array.isArray(doc.organizations)) problems.push('"organizations" must be a list');
  if (doc.projects !== undefined && !Array.isArray(doc.projects)) problems.push('"projects" must be a list');
  if (!list.length && !top.length) problems.push('the file has no "organizations" list and no top-level "projects" list');
  list.forEach((o, i) => {
    const r = asRecord(o);
    const id = asString(r.id);
    const where = `organizations[${i}]${id ? ` (${id})` : ''}`;
    if (!ID_RE.test(id)) problems.push(`${where}: id must be lowercase letters, digits and dashes`);
    else if (seenOrgs.has(id)) problems.push(`${where}: id is listed twice`);
    seenOrgs.add(id);
    const org: WorkspaceOrg = { id, name: asString(r.name, id), projects: [] };
    const owner = optString(r.git_owner);
    if (owner) org.git_owner = owner;
    if (r.budget !== undefined) {
      const bad = budgetProblems(r.budget);
      for (const b of bad) problems.push(`${where}: ${b}`);
      if (!bad.length) org.budget = parseBudgetPolicy(r.budget).policy;
    }
    const seenProjects = new Set<string>();
    asArray(r.projects).forEach((p, j) => {
      const pid = asString(asRecord(p).id);
      const pwhere = `${where}.projects[${j}]${pid ? ` (${pid})` : ''}`;
      if (ID_RE.test(pid) && seenProjects.has(pid)) problems.push(`${pwhere}: id is listed twice`);
      seenProjects.add(pid);
      org.projects.push(parseProjectSpec(p, pwhere, baseDir, problems));
    });
    orgs.push(org);
  });
  const standalone: WorkspaceProject[] = [];
  const seenTop = new Set<string>();
  top.forEach((p, j) => {
    const pid = asString(asRecord(p).id);
    const pwhere = `projects[${j}]${pid ? ` (${pid})` : ''}`;
    if (asRecord(p).org !== undefined && asRecord(p).org !== null) problems.push(`${pwhere}: a top-level project has no organization; list it under organizations[].projects instead`);
    if (ID_RE.test(pid) && seenTop.has(pid)) problems.push(`${pwhere}: id is listed twice`);
    seenTop.add(pid);
    standalone.push(parseProjectSpec(p, pwhere, baseDir, problems));
  });
  if (problems.length) throw new Error(`workspace file problems:\n  ${problems.join('\n  ')}`);
  return { organizations: orgs, projects: standalone };
}

/** Read and check a workspace file. */
export function loadWorkspaceFile(file: string): Workspace {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`no workspace file at ${abs}`);
  return parseWorkspace(YAML.parse(readText(abs)) ?? {}, path.dirname(abs));
}

/** Where a project stands on this machine after an import. */
export type ProjectState = 'not cloned yet' | 'path not found' | 'cloned, not initialized' | 'initialized';

export interface ImportReport {
  organizations: { id: string; change: 'created' | 'updated' | 'unchanged' }[];
  /** org is null for a standalone project. */
  projects: { org: string | null; id: string; change: 'created' | 'updated' | 'unchanged'; state: ProjectState; status: ProjectStatus }[];
}

/** Set name and git_owner in an existing company.yaml (keeping its comments). True when it changed. */
function updateCompanyMeta(org: WorkspaceOrg, home: string): boolean {
  const file = path.join(homePaths(home).company(org.id), 'company.yaml');
  const doc = YAML.parseDocument(readText(file));
  let changed = false;
  if (doc.get('name') !== org.name) {
    doc.set('name', org.name);
    changed = true;
  }
  if (org.git_owner && doc.get('git_owner') !== org.git_owner) {
    doc.set('git_owner', org.git_owner);
    changed = true;
  }
  if (org.budget) {
    const want = budgetToYaml(org.budget);
    const have = doc.get('budget');
    const haveJs = have && typeof have === 'object' && 'toJSON' in have ? (have as { toJSON(): unknown }).toJSON() : have;
    if (JSON.stringify(haveJs) !== JSON.stringify(want)) {
      doc.set('budget', want);
      changed = true;
    }
  }
  if (changed) writeText(file, doc.toString({ lineWidth: 0 }));
  return changed;
}

function stateOf(given: string): ProjectState {
  if (!given) return 'not cloned yet';
  const p = resolveProjectPath(given);
  if (!fs.existsSync(p)) return 'path not found';
  return fs.existsSync(projectPaths(p).config) ? 'initialized' : 'cloned, not initialized';
}

/**
 * Create or update the organizations and projects of a workspace in DEIR_HOME. Nothing is deleted:
 * organizations and projects missing from the file stay as they are, and fields the file leaves out
 * keep their stored values. Running it twice changes nothing the second time.
 */
export function importWorkspace(ws: Workspace, home: string = deirHome()): ImportReport {
  const report: ImportReport = { organizations: [], projects: [] };
  for (const org of ws.organizations) {
    let change: 'created' | 'updated' | 'unchanged' = 'unchanged';
    if (!companyExists(org.id, home)) {
      createCompany(org.id, { name: org.name }, home);
      updateCompanyMeta(org, home);
      change = 'created';
    } else if (updateCompanyMeta(org, home)) change = 'updated';
    report.organizations.push({ id: org.id, change });

    importProjects(org.id, org.projects, home, report);
  }
  if (ws.projects.length) importProjects(null, ws.projects, home, report);
  return report;
}

/** Register the projects of one scope (an organization, or null for standalone projects). */
function importProjects(org: string | null, projects: WorkspaceProject[], home: string, report: ImportReport): void {
  const existing = new Set(listProjects(org, home).map((p) => p.id));
  for (const p of projects) {
    const changed = registerProject(org, projectEntryOf(p), home);
    const entry = listProjects(org, home).find((e) => e.id === p.id);
    report.projects.push({
      org,
      id: p.id,
      change: !existing.has(p.id) ? 'created' : changed ? 'updated' : 'unchanged',
      state: stateOf(entry?.path ?? ''),
      status: entry?.status ?? p.status,
    });
  }
}

/** The registry fields of a parsed project. */
export function projectEntryOf(p: WorkspaceProject): Partial<ProjectEntry> & { id: string } {
  return {
    id: p.id,
    name: p.name,
    status: p.status,
    ...(p.repo.path ? { path: p.repo.path } : {}),
    ...(p.repo.url ? { url: p.repo.url } : {}),
    ...(p.notes ? { notes: p.notes } : {}),
    ...(p.stack ? { stack: p.stack } : {}),
    ...(p.budget ? { budget: p.budget } : {}),
  };
}
