// Discovering skills on the internet. "deir skills find" (and the Skills page) searches public skill
// registries for a project's stack and staffed roles and stores what it finds as proposals in
// the database (formerly DEIR_HOME/skills/proposals.json). Nothing found this way is used until a human accepts it into a
// capability: the source must be on the allowlist (the catalog's own sources plus the ones the human
// added in DEIR_HOME/skills/sources.yaml), and accepting asks for the usual "skill" approval; the scan runs
// when the skill is installed. Search makes read-only HTTP calls and runs no downloaded code.
import fs from 'node:fs';
import path from 'node:path';
import { addCapabilitySkill, resolveAll } from './capabilities.js';
import { allAgents, listCompanies, templateDir } from './company.js';
import { loadStacks } from './stacks.js';
import { parseGithubSource, skillNames } from './skills-install.js';
import { sha256 } from './util/hash.js';
import { asArray, asNumber, asRecord, asString, isRecord, optString } from './util/coerce.js';
import { nowIso, readYaml, writeYaml } from './util/fs.js';
import type { Approval, Company, Layer, Project } from './types.js';
import { LAYERS } from './types.js';
import { readSetting, writeSetting } from './db/settings.js';

/** Where discovery keeps its data: DEIR_HOME/skills/. */
export function discoveryPaths(home: string) {
  const dir = path.join(home, 'skills');
  return { dir, sources: path.join(dir, 'sources.yaml'), proposals: path.join(dir, 'proposals.json') };
}

// ---- Allowlist ----

/** A source skills may come from. */
export interface SkillSource {
  /** Repository URL, normalized to https://github.com/<owner>/<repo> where it is one. */
  url: string;
  /** catalog: named by the curated catalog; human: added by the person (deir skills sources add). */
  added_by: 'catalog' | 'human';
  added_at?: string;
  note?: string;
}

/** https://github.com/<owner>/<repo> (lower case) for a GitHub URL (any sub-path dropped); other URLs as given. */
export function normalizeSource(url: string): string {
  const gh = parseGithubSource(url.trim());
  // GitHub owner and repository names are case-insensitive; registries do not agree on case.
  return gh ? `https://github.com/${gh.owner}/${gh.repo}`.toLowerCase() : url.trim().replace(/\/+$/, '');
}

function collectSources(file: string, into: Set<string>): void {
  if (!fs.existsSync(file)) return;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isRecord(v)) {
      const src = optString(v.source);
      if (src && /^https?:\/\//.test(src)) into.add(normalizeSource(src));
      Object.values(v).forEach(walk);
    }
  };
  walk(readYaml(file, {}));
}

/** Sources the curated catalog uses: the software-company template and every organization's overrides. */
export function catalogSources(home: string): string[] {
  const set = new Set<string>();
  collectSources(path.join(templateDir('software-company'), 'capabilities.yaml'), set);
  for (const org of listCompanies(home)) collectSources(path.join(home, 'companies', org, 'capabilities.yaml'), set);
  collectSources(path.join(home, 'workspace', 'capabilities.yaml'), set);
  return [...set].sort();
}

function readHumanSources(home: string): SkillSource[] {
  return asArray(asRecord(readYaml(discoveryPaths(home).sources, {})).sources)
    .filter(isRecord)
    .map((r) => ({ url: normalizeSource(asString(r.url)), added_by: 'human' as const, ...(optString(r.added_at) ? { added_at: asString(r.added_at) } : {}), ...(optString(r.note) ? { note: asString(r.note) } : {}) }))
    .filter((s) => s.url);
}

function writeHumanSources(home: string, list: SkillSource[]): void {
  writeYaml(
    discoveryPaths(home).sources,
    { sources: list.map((s) => ({ url: s.url, ...(s.added_at ? { added_at: s.added_at } : {}), ...(s.note ? { note: s.note } : {}) })) },
    'Skill sources the human allowed, on top of the catalog\'s own. Written by "deir skills sources add|remove" and the Skills page.',
  );
}

/** The allowlist: catalog sources, then the ones the human added. */
export function listSources(home: string): SkillSource[] {
  const human = readHumanSources(home);
  const catalog = catalogSources(home).filter((u) => !human.some((h) => h.url === u)).map((url) => ({ url, added_by: 'catalog' as const }));
  return [...catalog, ...human];
}

/** True when skills may come from this source. */
export function isAllowedSource(home: string, url: string): boolean {
  const u = normalizeSource(url);
  return listSources(home).some((s) => s.url === u);
}

/** Allow a source (a human's decision). */
export function addSource(home: string, url: string, note?: string): SkillSource {
  const u = normalizeSource(url);
  if (!/^https:\/\//.test(u)) throw new Error('a source is an https URL, e.g. https://github.com/<owner>/<repo>');
  const list = readHumanSources(home);
  const have = list.find((s) => s.url === u);
  if (have) return have;
  const s: SkillSource = { url: u, added_by: 'human', added_at: nowIso(), ...(note ? { note } : {}) };
  writeHumanSources(home, [...list, s]);
  return s;
}

/** Remove a source the human added (catalog sources stay: change the catalog for those). */
export function removeSource(home: string, url: string): boolean {
  const u = normalizeSource(url);
  const list = readHumanSources(home);
  if (!list.some((s) => s.url === u)) return false;
  writeHumanSources(home, list.filter((s) => s.url !== u));
  return true;
}

// ---- Search ----

/** One repository or skill a registry returned. */
export interface Candidate {
  source: string;
  name: string;
  description: string;
  stars?: number;
  installs?: number;
  license?: string;
  updated_at?: string;
  /** A skill name inside the source, when the registry gives one. */
  skill?: string;
  registry: string;
}

/** A search provider: one query in, candidates out. */
export interface Registry {
  id: string;
  search(query: string, http: HttpGet): Promise<Candidate[]>;
}

/** GET a URL and parse JSON (tests pass a fake). */
export type HttpGet = (url: string) => Promise<unknown>;

export const httpGetJson: HttpGet = async (url) => {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'deir-skills-discovery' } });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return (await res.json()) as unknown;
};

/** GitHub repository search over repos tagged as agent skills (no token: 10 searches a minute). */
export const githubRegistry: Registry = {
  id: 'github',
  async search(query, http) {
    const q = `${query} topic:agent-skills archived:false`;
    const data = asRecord(await http(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=10`));
    return asArray(data.items)
      .filter(isRecord)
      .map((r) => ({
        source: normalizeSource(asString(r.html_url)),
        name: asString(r.full_name),
        description: asString(r.description),
        stars: asNumber(r.stargazers_count, 0),
        ...(optString(asRecord(r.license).spdx_id) && asString(asRecord(r.license).spdx_id) !== 'NOASSERTION' ? { license: asString(asRecord(r.license).spdx_id) } : {}),
        ...(optString(r.pushed_at) ? { updated_at: asString(r.pushed_at) } : {}),
        registry: 'github',
      }));
  },
};

/**
 * skills.sh, the open skills directory (GET /api/search?q=, no key). One result per skill, with install
 * counts. Sources that are not a GitHub "<owner>/<repo>" (well-known domains and the like) are dropped:
 * Deir installs from GitHub repositories only. SKILLS_API_URL overrides the base URL, as in the skills CLI.
 */
export const skillsShRegistry: Registry = {
  id: 'skills.sh',
  async search(query, http) {
    const base = (process.env.SKILLS_API_URL ?? 'https://skills.sh').replace(/\/+$/, '');
    const data = asRecord(await http(`${base}/api/search?q=${encodeURIComponent(query)}&limit=25`));
    return asArray(data.skills)
      .filter(isRecord)
      .filter((r) => /^[\w.-]+\/[\w.-]+$/.test(asString(r.source)))
      .map((r) => {
        const skill = asString(r.skillId) || asString(r.name);
        const installs = toCount(r.installs);
        return {
          source: normalizeSource(`https://github.com/${asString(r.source)}`),
          name: `${asString(r.source)} · ${skill}`,
          description: asString(r.description),
          skill,
          ...(installs !== undefined ? { installs } : {}),
          registry: 'skills.sh',
        };
      });
  },
};

/** Registries searched by default: skills.sh (per skill, with installs), then GitHub (per repository). */
export const REGISTRIES: Registry[] = [skillsShRegistry, githubRegistry];

const ROLE_QUERIES: Record<string, string> = {
  'code-reviewer': 'code review',
  'security-reviewer': 'security audit',
  'qa-tester': 'testing',
  'ui-designer': 'design system',
  'design-critic': 'ui design',
  'visual-identity': 'brand identity',
  'tech-writer': 'documentation',
  devops: 'ci devops',
  architect: 'architecture',
  'product-manager': 'spec prd',
  marketer: 'marketing seo',
};

/** What to search for a project: its stack's labels and its staffed roles' specialties (at most `max`). */
export function discoveryQueries(project: Project, company: Company, max = 8): string[] {
  const stacks = loadStacks();
  const out: string[] = [];
  for (const layer of LAYERS as readonly Layer[]) {
    for (const id of project.stack[layer] ?? []) {
      const label = stacks.get(id)?.label ?? id;
      out.push(label.split(/[ /(]/)[0]?.toLowerCase() ?? id);
    }
  }
  for (const a of allAgents(company).filter((x) => x.enabled)) {
    const q = ROLE_QUERIES[a.role];
    if (q) out.push(q);
  }
  return [...new Set(out.filter(Boolean))].slice(0, max);
}

// ---- Proposals ----

export type ProposalStatus = 'proposed' | 'accepted' | 'rejected';

/** A skill source found by discovery, waiting for the human. */
export interface Proposal {
  id: string;
  source: string;
  name: string;
  description: string;
  stars?: number;
  installs?: number;
  license?: string;
  updated_at?: string;
  skill?: string;
  registries: string[];
  queries: string[];
  /** Projects it was found for: "<org>/<project>" or "<project>" for a standalone one. */
  projects: string[];
  status: ProposalStatus;
  found_at: string;
  decided_at?: string;
  /** Set on accept: where it went and the approval that decides it. */
  capability?: string;
  approval_id?: string;
}

export function readProposals(home: string): Proposal[] {
  return asArray(asRecord(readSetting(home, 'skill_proposals', discoveryPaths(home).proposals) ?? {}).proposals)
    .filter(isRecord)
    .map((r) => r as unknown as Proposal)
    .filter((p) => typeof p.id === 'string' && typeof p.source === 'string');
}

function writeProposals(home: string, list: Proposal[]): void {
  writeSetting(home, 'skill_proposals', { version: 1, proposals: list }, discoveryPaths(home).proposals);
}

/** Sources and "<source>#<skill>" keys a project's capabilities already use (for discoverSkills). */
export function usedByProject(project: Project, company: Company, home: string): { used: string[]; usedSkills: string[] } {
  const used = new Set<string>();
  const usedSkills = new Set<string>();
  for (const r of resolveAll(project, company, home)) {
    for (const m of r.binding.skills) {
      if (!m.source) continue;
      const src = normalizeSource(m.source);
      used.add(src);
      for (const n of skillNames(m.skill)) usedSkills.add(`${src}#${n}`);
    }
  }
  return { used: [...used], usedSkills: [...usedSkills] };
}

/** The result of one discovery run. */
export interface DiscoveryRun {
  project: string;
  queries: string[];
  found: Proposal[];
  errors: string[];
}

/**
 * Search every registry for the project's stack and roles and store new candidates as proposals. A
 * source the project's capabilities already use is skipped; known proposals get the new query and project.
 */
export async function discoverSkills(
  project: Project, company: Company, home: string,
  opts: { http?: HttpGet; registries?: Registry[]; queries?: string[]; used?: string[]; usedSkills?: string[] } = {},
): Promise<DiscoveryRun> {
  const http = opts.http ?? httpGetJson;
  const queries = opts.queries?.length ? opts.queries : discoveryQueries(project, company);
  const used = new Set((opts.used ?? []).map(normalizeSource));
  // "<source>#<skill folder>" for skills the project already uses: a registry that names skills can still
  // propose a new skill from a repository the project uses.
  const usedSkills = new Set(opts.usedSkills ?? []);
  const key = project.company ? `${project.company}/${project.id}` : project.id;
  const list = readProposals(home);
  const run: DiscoveryRun = { project: key, queries, found: [], errors: [] };
  for (const reg of opts.registries ?? REGISTRIES) {
    for (const q of queries) {
      let hits: Candidate[] = [];
      try {
        hits = await reg.search(q, http);
      } catch (e) {
        run.errors.push(`${reg.id} "${q}": ${(e as Error).message}`);
        if (/\b(403|429)\b/.test((e as Error).message)) break; // rate limited: stop this registry
        continue;
      }
      for (const c of hits) {
        if (!c.source) continue;
        if (c.skill ? usedSkills.has(`${c.source}#${c.skill}`) : used.has(c.source)) continue;
        const id = sha256(`${c.source}#${c.skill ?? ''}`).slice(0, 10);
        let p = list.find((x) => x.id === id);
        if (!p) {
          p = {
            id, source: c.source, name: c.name, description: c.description, registries: [], queries: [], projects: [], status: 'proposed', found_at: nowIso(),
            ...(c.stars !== undefined ? { stars: c.stars } : {}), ...(c.installs !== undefined ? { installs: c.installs } : {}),
            ...(c.license ? { license: c.license } : {}), ...(c.updated_at ? { updated_at: c.updated_at } : {}), ...(c.skill ? { skill: c.skill } : {}),
          };
          list.push(p);
        } else {
          if (c.stars !== undefined) p.stars = c.stars;
          if (c.installs !== undefined) p.installs = c.installs;
        }
        if (!p.registries.includes(reg.id)) p.registries.push(reg.id);
        if (!p.queries.includes(q)) p.queries.push(q);
        if (!p.projects.includes(key)) p.projects.push(key);
        if (!run.found.includes(p)) run.found.push(p);
      }
    }
  }
  list.sort((a, b) => (b.installs ?? b.stars ?? 0) - (a.installs ?? a.stars ?? 0));
  writeProposals(home, list);
  return run;
}

/**
 * Accept a proposal into one of the project's capabilities (a human's decision). The source must be on the
 * allowlist; the skill is added as pending and a "skill" approval asks the human, as for any swap.
 */
export function acceptProposal(
  project: Project, company: Company, home: string, id: string, capability: string, skill: string, opts: { ref?: string; actor?: string } = {},
): { proposal: Proposal; approval: Approval } {
  const list = readProposals(home);
  const p = list.find((x) => x.id === id);
  if (!p) throw new Error(`no proposal "${id}" (deir skills proposals lists them)`);
  if (p.status !== 'proposed') throw new Error(`proposal ${id} is already ${p.status}`);
  if (!isAllowedSource(home, p.source)) throw new Error(`${p.source} is not an allowed source yet. Read it, then allow it: deir skills sources add ${p.source}`);
  const gh = parseGithubSource(p.source);
  const pack = gh ? gh.repo : p.name;
  const { approval } = addCapabilitySkill(project, company, home, capability, { skill: `${pack}:${skill}`, source: p.source, ref: opts.ref ?? 'to-pin', ...(p.license ? { license: p.license } : {}) }, { actor: opts.actor ?? 'human:cli' });
  p.status = 'accepted';
  p.decided_at = nowIso();
  p.capability = capability;
  p.approval_id = approval.id;
  writeProposals(home, list);
  return { proposal: p, approval };
}

/** Reject a proposal: it stays in the list (so discovery does not propose it again) as rejected. */
export function rejectProposal(home: string, id: string): Proposal {
  const list = readProposals(home);
  const p = list.find((x) => x.id === id);
  if (!p) throw new Error(`no proposal "${id}"`);
  p.status = 'rejected';
  p.decided_at = nowIso();
  writeProposals(home, list);
  return p;
}

/** Number helper for registries that return counts as strings. */
export function toCount(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}
