// Installing the skills a project's capabilities resolve to. Until now the catalog and the lock named
// skills but nothing put them on disk. "deir skills install" shows the plan (every skill, its source and
// the ref it would pin) and, only with --yes from a human at a terminal, fetches each source at one
// commit, copies the named skill folders into <repo>/.claude/skills/<name>/, scans them, and records the
// commit and a content hash per skill in .deir/skills.lock.json. Agents never install (the CLI refuses
// agent sessions and the guard blocks the command); "deir skills status" re-hashes what is installed.
import { readRepoSkills, repoSkillsFor } from './repo-skills.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { lockCapabilities, memberId, memberLocked, readLock, resolveAll, reviewInstalled } from './capabilities.js';
import { orgOf } from './company.js';
import { projectPaths } from './paths.js';
import { skillSource } from './skill-choices.js';
import { essentialSkills } from './skill-order.js';
import { heldSkills, keepInstallProblems, readInstallProblems } from './skill-problems.js';
import { scanSkill } from './skill-scan.js';
import { asArray, asRecord, asString, asStringList, isRecord } from './util/coerce.js';
import { nowIso, readJson, readText, writeJson } from './util/fs.js';
import { hashPath, listFilesRecursive } from './util/hash.js';
import type { Company, Project, SkillScan } from './types.js';

/** One source+skill to install, with every capability that uses it. */
export interface InstallItem {
  /** source#skill, as in the capabilities lock. */
  id: string;
  capabilities: string[];
  /** The skill as the catalog names it: "pack:a,b" or "pack". */
  skill: string;
  /** Skill folder names to install. */
  names: string[];
  source: string;
  /** Ref from the catalog ("to-pin" or absent means the default branch, pinned at install). */
  ref?: string;
  /** github: fetched and installed; manual: a source Deir cannot fetch (a docs page, a package). */
  kind: 'github' | 'manual';
  /** Fetch URL, ref to fetch and folder inside the repo, for github sources. */
  repoUrl?: string;
  fetchRef?: string;
  subpath?: string;
  /** Files and folders of the skill left out of the installed copy (the catalog's `omit`). */
  omit?: string[];
  note?: string;
}

/** A skill folder installed in the repo. */
export interface InstalledSkill {
  name: string;
  /** Repo-relative path, e.g. .claude/skills/tdd. */
  path: string;
  sha256: string;
  scan: SkillScan;
  /** The name the catalog asks for it by, when its folder is called otherwise. */
  asked?: string;
  /** Its own version, when the scan stopped the newer one and this copy stayed. */
  commit?: string;
}

/** What one install of one item left on disk. */
export interface InstallRecord {
  id: string;
  skill: string;
  source: string;
  capabilities: string[];
  /** The commit the source was fetched at: the pinned version. */
  commit: string;
  /** What the catalog left out when it was installed. */
  omit?: string[];
  skills: InstalledSkill[];
  installed_at: string;
}

/** The outcome of installing one item. */
export interface InstallResult {
  item: InstallItem;
  status: 'installed' | 'up-to-date' | 'manual' | 'not-found' | 'flagged' | 'failed';
  commit?: string;
  installed: InstalledSkill[];
  /** Names asked for that the source does not have. */
  missing: string[];
  /** The missing ones that are templates their package renders into the project. */
  templates: string[];
  /** Skills not installed because the scan flagged them, with the findings. */
  flagged: { name: string; findings: string[] }[];
  /** Skills not installed because another skill of that name is already there. */
  conflicts: string[];
  /** Up to date, and what is left out is known already: nothing was tried again. */
  held?: true;
  message?: string;
}

const LOCK_FILE = 'skills.lock.json';

function lockFile(root: string): string {
  return path.join(projectPaths(root).dir, LOCK_FILE);
}

/** Read .deir/skills.lock.json. */
/** The folders "deir skills install" copied into this repo (e.g. .claude/skills/tdd), for .git/info/exclude. */
export function installedSkillPaths(root: string): string[] {
  return Object.values(readInstalled(root)).flatMap((r) => r.skills.map((s) => s.path));
}

export function readInstalled(root: string): Record<string, InstallRecord> {
  const raw = asRecord(asRecord(readJson(lockFile(root), {})).installed);
  const out: Record<string, InstallRecord> = {};
  for (const [id, v] of Object.entries(raw)) {
    if (!isRecord(v)) continue;
    const omit = asStringList(v.omit);
    out[id] = {
      id,
      skill: asString(v.skill),
      source: asString(v.source),
      capabilities: asArray(v.capabilities).map((c) => asString(c)).filter(Boolean),
      commit: asString(v.commit),
      skills: asArray(v.skills).filter(isRecord).map((s) => ({
        name: asString(s.name),
        path: asString(s.path),
        sha256: asString(s.sha256),
        ...(s.asked ? { asked: asString(s.asked) } : {}),
        ...(s.commit ? { commit: asString(s.commit) } : {}),
        scan: { status: asRecord(s.scan).status === 'flagged' ? 'flagged' : asRecord(s.scan).status === 'clean' ? 'clean' : 'not-scanned', findings: asArray(asRecord(s.scan).findings).map((f) => asString(f)) },
      })),
      installed_at: asString(v.installed_at),
      ...(omit.length ? { omit } : {}),
    };
  }
  return out;
}

function writeInstalled(root: string, installed: Record<string, InstallRecord>): void {
  writeJson(lockFile(root), { version: 1, note: 'Written by "deir skills install". Each source is pinned to one commit; sha256 is the content hash of the installed folder.', installed });
}

/** Take skills whose folders were removed off the record. */
export function forgetInstalled(root: string, names: string[]): void {
  const installed = readInstalled(root);
  for (const [id, rec] of Object.entries(installed)) {
    rec.skills = rec.skills.filter((s) => !names.includes(s.name));
    if (!rec.skills.length) delete installed[id];
  }
  writeInstalled(root, installed);
}

/** Split "pack:a,b" into its skill names; none for a bare name, which is the skill's own (wantedNames). */
export function skillNames(skill: string): string[] {
  const at = skill.indexOf(':');
  if (at < 0) return [];
  return skill
    .slice(at + 1)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The skills an entry of the catalog asks for: the ones it names, or the one named like the entry itself. */
export function wantedNames(skill: string): string[] {
  const names = skillNames(skill);
  return names.length ? names : [skill];
}

/** The skills of an install record an entry asks for. With `all`, a person's entry with no names keeps every skill an older version installed for it. */
export function askedFor<T extends { name: string; asked?: string }>(skill: string, have: T[], all = false): T[] {
  const named = wantedNames(skill).flatMap((n) => have.filter((s) => s.name === n || s.asked === n));
  return named.length || skillNames(skill).length || !all ? named : have;
}

/** The installed copy of a skill the catalog asks for by this name, when its files are there. */
export function isInstalled(root: string, rec: InstallRecord | undefined, name: string): InstalledSkill | undefined {
  const have = rec?.skills.find((s) => s.name === name || s.asked === name);
  return have && fs.existsSync(path.join(root, ...have.path.split('/'), 'SKILL.md')) ? have : undefined;
}

/** Parse a GitHub source: https://github.com/<owner>/<repo>[/tree/<ref>/<path>]. */
export function parseGithubSource(source: string): { owner: string; repo: string; ref?: string; subpath?: string } | null {
  const m = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/]+)(?:\/(.+?))?)?\/?$/.exec(source.trim());
  if (!m || !m[1] || !m[2]) return null;
  return { owner: m[1], repo: m[2], ...(m[3] ? { ref: m[3] } : {}), ...(m[4] ? { subpath: m[4] } : {}) };
}

/** Capabilities the repo has skills of its own for, with those skills: only Deir's essential skills are offered there. */
export function repoCoveredCapabilities(project: Project, company: Company, home: string): { capability: string; repo: string[] }[] {
  const scan = readRepoSkills(project.root);
  return resolveAll(project, company, home)
    .map((r) => ({ capability: r.id, repo: repoSkillsFor(project, scan, r.id, company) }))
    .filter((x) => x.repo.length);
}

/**
 * Every skill the project's staffed agents use, one item per source+skill, with what install would fetch.
 * Where the repo has skills of its own, only the essential skills of Deir's roles and the ones a person chose are
 * offered; none where a person chose the repo's skills only. A skill the repo has under the same name is left out.
 */
export function installPlan(project: Project, company: Company, home: string): InstallItem[] {
  const items = new Map<string, InstallItem>();
  const covered = new Set(repoCoveredCapabilities(project, company, home).map((c) => c.capability));
  const essential = essentialSkills(company.template);
  const declined = new Set(project.skills_declined ?? []);
  const own = new Set(readRepoSkills(project.root).skills.filter((s) => s.kind === 'skill').map((s) => s.name));
  for (const r of resolveAll(project, company, home)) {
    if (covered.has(r.id) && skillSource(project, company, r.id) === 'repo') continue;
    for (const m of r.binding.skills) {
      const id = memberId(m);
      const all = wantedNames(m.skill);
      const only = covered.has(r.id) && !r.chosen?.includes(id);
      const names = all.filter((n) => !own.has(n) && !declined.has(n) && (!only || essential.has(n)));
      if (!names.length) continue;
      const have = items.get(id);
      if (have) {
        have.capabilities.push(r.id);
        have.names = all.filter((n) => have.names.includes(n) || names.includes(n));
        continue;
      }
      const item: InstallItem = { id, capabilities: [r.id], skill: m.skill, names, source: m.source ?? '', kind: 'manual' };
      if (m.ref && m.ref !== 'to-pin') item.ref = m.ref;
      if (m.omit) item.omit = m.omit;
      const gh = m.source ? parseGithubSource(m.source) : null;
      if (gh) {
        item.kind = 'github';
        item.repoUrl = `https://github.com/${gh.owner}/${gh.repo}.git`;
        item.fetchRef = item.ref ?? gh.ref ?? 'HEAD';
        if (gh.subpath) item.subpath = gh.subpath;
      } else {
        item.note = m.source ? 'not a GitHub repository: install it by hand from its page' : 'no source in the catalog';
      }
      items.set(id, item);
    }
  }
  return [...items.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Fetches one ref of a git repo into a folder and returns the commit. Replaced in tests. */
export type Fetcher = (repoUrl: string, ref: string, dest: string, subpath?: string) => string;

function git(args: string[], cwd: string, input = ''): string {
  // The file list of a big repo is several MB, over Node's default limit.
  return execFileSync('git', args, { cwd, input, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }).trim();
}

/** Why a fetch failed: what git said, else the error's first line. */
function fetchError(e: unknown): string {
  const said = String((e as { stderr?: unknown }).stderr ?? '').split('\n').find((l) => /^(fatal|error):/.test(l));
  return said ?? (e as Error).message.split('\n')[0] ?? '';
}

/** Remove what stopped installs left in a source's cache (another install may be writing a recent one). */
function clearStaleFetches(cacheRoot: string): void {
  if (!fs.existsSync(cacheRoot)) return;
  for (const n of fs.readdirSync(cacheRoot)) {
    const at = Number(/^tmp-\d+-(\d+)(?:-stage)?$/.exec(n)?.[1]);
    if (at && Date.now() - at > 3_600_000) fs.rmSync(path.join(cacheRoot, n), { recursive: true, force: true });
  }
}

/**
 * Default fetcher: a shallow fetch of exactly one ref (a commit, a branch or HEAD) with git, writing only the
 * folders that hold a SKILL.md (or a SKILL.* template) and the repo's license files. The rest of a repo can be
 * huge, and can have paths longer than Windows allows (vercel/next.js), which would stop the checkout.
 */
export const gitFetch: Fetcher = (repoUrl, ref, dest) => {
  fs.mkdirSync(dest, { recursive: true });
  git(['init', '--quiet'], dest);
  git(['config', 'core.longpaths', 'true'], dest); // this copy only
  git(['fetch', '--quiet', '--depth', '1', '--filter=blob:none', repoUrl, ref], dest);
  const commit = git(['rev-parse', 'FETCH_HEAD^{commit}'], dest);
  const files = git(['ls-tree', '-r', '-z', '--name-only', commit], dest).split('\0');
  const folders = files
    .filter((f) => /(^|\/)SKILL\.[^/]+$/.test(f))
    .map((f) => path.posix.dirname(f));
  if (!folders.length) return commit;
  // A skill at the top of the repo is the whole repo.
  if (!folders.includes('.')) {
    // Exact names: where git ignores case, a pattern such as LICEN[CS]E* matches nothing.
    const patterns = [...[...new Set(folders)].map((d) => `${d}/`), ...files.filter((f) => LICENSE_FILE.test(f))].map((p) => `/${p.replace(/[\\*?[\]]/g, '\\$&')}`);
    git(['sparse-checkout', 'set', '--no-cone', '--stdin'], dest, `${patterns.join('\n')}\n`);
  }
  git(['checkout', '--quiet', commit], dest);
  return commit;
};

/** Skill folders (with a SKILL.md) under a checkout, by folder name and by the name in the front matter. */
export function findSkillFolders(base: string): { dir: string; folder: string; name: string }[] {
  const out: { dir: string; folder: string; name: string }[] = [];
  if (!fs.existsSync(base)) return out;
  const files = listFilesRecursive(base).map((rel) => rel.split(/[\\/]/)).filter((p) => p[p.length - 1] === 'SKILL.md');
  // A source may hold copies of a skill for several tools: the one nearest the top comes first.
  for (const parts of files.sort((a, b) => a.length - b.length)) {
    if (parts.some((p) => p === '.git' || p === 'node_modules' || /^(?:__)?fixtures?(?:__)?$/i.test(p))) continue;
    const dir = path.join(base, ...parts.slice(0, -1));
    const fm = /^---\s*\n([\s\S]*?)\n---/.exec(readText(path.join(dir, 'SKILL.md')).replace(/\r\n/g, '\n'));
    const folder = path.basename(dir);
    // A skill at the top of its repo sits in a folder named after the commit.
    const atTop = /^[0-9a-f]{40}$/.test(folder);
    const name = (fm && /^name:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(fm[1] ?? '')?.[1]) || folder;
    out.push({ dir, folder: atTop ? name.trim() : folder, name: name.trim() });
  }
  return out;
}

/** Copy a skill folder without git data, packages and what the catalog leaves out. */
function copySkill(src: string, dst: string, omit: string[] = []): void {
  fs.rmSync(dst, { recursive: true, force: true });
  const out = omit.map((o) => o.replace(/\/+$/, ''));
  fs.cpSync(src, dst, {
    recursive: true,
    filter: (p) => {
      const parts = path.relative(src, p).split(/[\\/]/);
      return !parts.includes('.git') && !parts.includes('node_modules') && !out.some((o) => o === parts.slice(0, o.split('/').length).join('/'));
    },
  });
}

const LICENSE_FILE = /^(?:licen[cs]e|notice)(?:\.\w+)?$/i;

/** The license and credit files at the top of a checkout. */
function licenseFiles(checkout: string): string[] {
  return fs.existsSync(checkout) ? fs.readdirSync(checkout).filter((f) => LICENSE_FILE.test(f)) : [];
}

/** The folder to install: the skill as the source has it, or a trimmed copy that carries the source's license files. */
function stageSkill(hit: string, checkout: string, item: InstallItem, stage: string): string {
  if (!item.omit) return hit;
  const dir = path.join(stage, path.basename(hit));
  copySkill(hit, dir, item.omit);
  const own = licenseFiles(dir).map((f) => path.parse(f).name.toLowerCase());
  for (const f of licenseFiles(checkout)) if (!own.includes(path.parse(f).name.toLowerCase())) fs.copyFileSync(path.join(checkout, f), path.join(dir, f));
  return dir;
}

const sameOmit = (rec: InstallRecord, item: InstallItem): boolean => (rec.omit ?? []).join('\n') === (item.omit ?? []).join('\n');

export interface InstallOptions {
  /** Fetch function (tests pass a fake). */
  fetch?: Fetcher;
  /** Install these skills even though the scan flagged them (after a human read them). */
  allowFlagged?: string[];
  /** Install only these items of the plan (their ids, source#skill); default every item. */
  only?: string[];
}

/**
 * Install every item of the plan into the repo (a human ran this with --yes). Sources are cached in
 * DEIR_HOME/cache/skills/<owner>__<repo>/<commit>/. Folders already in .claude/skills that Deir did not
 * install are never overwritten.
 */
export function installSkills(project: Project, company: Company, home: string, opts: InstallOptions = {}): InstallResult[] {
  const fetch = opts.fetch ?? gitFetch;
  const allow = new Set(opts.allowFlagged ?? []);
  const installed = readInstalled(project.root);
  const ours = new Set(Object.values(installed).flatMap((r) => r.skills.map((s) => s.name)));
  const results: InstallResult[] = [];
  const skillsDir = path.join(project.root, '.claude', 'skills');
  const only = opts.only ? new Set(opts.only) : null;
  const problems = readInstallProblems(home, orgOf(company), project.id);
  for (const item of installPlan(project, company, home)) {
    if (only && !only.has(item.id)) continue;
    const res: InstallResult = { item, status: 'manual', installed: [], missing: [], templates: [], flagged: [], conflicts: [] };
    results.push(res);
    if (item.kind !== 'github' || !item.repoUrl) {
      res.message = item.note;
      continue;
    }
    const gh = parseGithubSource(item.source);
    const cacheRoot = path.join(home, 'cache', 'skills', `${gh?.owner}__${gh?.repo}`);
    const tmp = path.join(cacheRoot, `tmp-${process.pid}-${Date.now()}`);
    let checkout: string;
    try {
      clearStaleFetches(cacheRoot);
      const prev = installed[item.id];
      // A copy from before may hold only another item's folder: use it when it has every skill asked for.
      const pinned = item.ref ? path.join(cacheRoot, item.ref) : '';
      const has = pinned && fs.existsSync(pinned) ? findSkillFolders(item.subpath ? path.join(pinned, item.subpath) : pinned) : [];
      // A trimmed copy needs the source's license files, which copies from before do not have.
      const complete = has.length && item.names.every((n) => has.some((f) => f.folder === n || f.name === n)) && (!item.omit || licenseFiles(pinned).length);
      const cachedPin = complete ? pinned : null;
      if (cachedPin) {
        checkout = cachedPin;
        res.commit = item.ref;
      } else {
        const commit = fetch(item.repoUrl, item.fetchRef ?? 'HEAD', tmp, item.subpath);
        checkout = path.join(cacheRoot, commit);
        fs.rmSync(checkout, { recursive: true, force: true });
        fs.renameSync(tmp, checkout);
        res.commit = commit;
      }
      const left = item.names.filter((n) => !isInstalled(project.root, prev, n));
      const known = heldSkills(item, problems);
      const settled = left.every((n) => known.some((h) => h.name === n) && !allow.has(n));
      if (prev && settled && prev.commit === res.commit && sameOmit(prev, item) && prev.skills.every((s) => fs.existsSync(path.join(project.root, s.path)) && hashPath(path.join(project.root, s.path)).sha256 === s.sha256)) {
        res.status = 'up-to-date';
        res.installed = prev.skills;
        if (left.length) res.held = true;
        continue;
      }
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      res.status = 'failed';
      res.message = `could not fetch ${item.repoUrl} at ${item.fetchRef}: ${fetchError(e)}`;
      continue;
    }
    const found = findSkillFolders(item.subpath ? path.join(checkout, item.subpath) : checkout);
    const bare = !skillNames(item.skill).length;
    const known = item.names.some((n) => found.some((f) => f.folder === n || f.name === n));
    // A source with one skill under another name than the entry's: that one is meant.
    const single = bare && !known && found.length === 1 ? found[0] : undefined;
    const record: InstallRecord = { id: item.id, skill: item.skill, source: item.source, capabilities: item.capabilities, commit: res.commit ?? '', ...(item.omit ? { omit: item.omit } : {}), skills: [], installed_at: nowIso() };
    const stage = `${tmp}-stage`;
    for (const name of item.names) {
      const hit = single ?? found.find((f) => f.folder === name) ?? found.find((f) => f.name === name);
      if (!hit) {
        res.missing.push(name);
        continue;
      }
      const dir = stageSkill(hit.dir, checkout, item, stage);
      const scan = scanSkill(dir);
      const before = installed[item.id]?.skills.find((s) => s.name === hit.folder);
      // The same files as the copy that is on record: a person allowed them then.
      if (scan.status === 'flagged' && !allow.has(hit.folder) && !allow.has(name) && before?.sha256 !== hashPath(dir).sha256) {
        res.flagged.push({ name, findings: scan.findings });
        if (before && fs.existsSync(path.join(project.root, ...before.path.split('/')))) record.skills.push({ ...before, commit: before.commit ?? installed[item.id]?.commit ?? '' });
        continue;
      }
      const dst = path.join(skillsDir, hit.folder);
      if (fs.existsSync(dst) && !ours.has(hit.folder)) {
        res.conflicts.push(name);
        continue;
      }
      copySkill(dir, dst);
      ours.add(hit.folder);
      // The folder now holds this item's skill: an item that installed it before (another source) no longer does.
      for (const [id, rec] of Object.entries(installed)) {
        if (id === item.id || !rec.skills.some((s) => s.name === hit.folder)) continue;
        rec.skills = rec.skills.filter((s) => s.name !== hit.folder);
        if (!rec.skills.length) delete installed[id];
      }
      const rel = path.relative(project.root, dst).split(path.sep).join('/');
      record.skills.push({ name: hit.folder, path: rel, sha256: hashPath(dst).sha256, scan, ...(name !== hit.folder ? { asked: name } : {}) });
    }
    fs.rmSync(stage, { recursive: true, force: true });
    res.installed = record.skills;
    if (record.skills.length) {
      installed[item.id] = record;
      res.status = 'installed';
    } else res.status = res.flagged.length ? 'flagged' : 'not-found';
    if (bare && !known && found.length > 1) {
      const all = [...new Set(found.map((f) => f.folder))];
      res.message = `the source has ${all.length} skills: ${all.join(', ')}. Name the ones you want: "${item.skill}:<skill>,<skill>"`;
    }
    if (!found.length) res.message = 'the source has no SKILL.md folders (it may install its skills its own way)';
    const templated = res.missing.filter((n) => hasTemplate(checkout, n));
    res.templates = templated;
    if (templated.length) res.message = `${templated.join(', ')} ${templated.length === 1 ? 'is a template' : 'are templates'} (SKILL.blade.php) that the package renders into the project itself, e.g. "php artisan boost:install"`;
  }
  writeInstalled(project.root, installed);
  keepInstallProblems(project, company, home, results);
  // An optional capability that is on by default was never switched on, so never locked: the human's install
  // is its review, as "deir cap on" would be.
  const locked = readLock(project.root).capabilities;
  for (const r of resolveAll(project, company, home)) if (r.optional && !locked[r.id]) lockCapabilities(project, company, home, r.id);
  // The human chose these skills at this source and version: that is their review, so agents load them.
  reviewInstalled(project, company, home, results.filter((x) => x.status === 'installed' || x.status === 'up-to-date').map((x) => x.item.id));
  return results;
}

/** Where one item of the plan stands in this repo. */
export interface InstallStatusItem {
  /** source#skill, as in the plan. */
  id: string;
  /** The skills it asks for. */
  names: string[];
  /** The ones an install would add or bring up to date now: not the ones known to be left out again. */
  todo: string[];
  skill: string;
  source: string;
  /** The version: the pinned ref of the catalog, else the commit it was installed at. */
  ref: string | null;
  capabilities: string[];
  /** new: never installed; update: the catalog pins another version or leaves out other files, installed files are gone, or the lock
   * reviewed another skill or version for its capability; installed. */
  status: 'new' | 'update' | 'installed';
}

/** Every skill of the plan Deir can fetch (GitHub sources) and whether it is installed, new or to update. */
export function installStatus(project: Project, company: Company, home: string): InstallStatusItem[] {
  const done = readInstalled(project.root);
  const lock = readLock(project.root);
  const problems = readInstallProblems(home, orgOf(company), project.id);
  const resolved = resolveAll(project, company, home);
  // Installed, but the lock reviewed another skill or version for its capability: agents do not load it from
  // the start until the human installs (reviews) it again.
  const unreviewed = (id: string, caps: string[]) =>
    caps.some((cap) => {
      const m = resolved.find((r) => r.id === cap)?.binding.skills.find((x) => memberId(x) === id);
      return !!m && !memberLocked(lock, cap, m);
    });
  return installPlan(project, company, home)
    .filter((i) => i.kind === 'github')
    .map((item) => {
      const rec = done[item.id];
      const held = heldSkills(item, problems).map((h) => h.name);
      let status: InstallStatusItem['status'] = 'new';
      if (rec && rec.skills.length) {
        // A catalog pin to a commit that is not the installed one: an update. A branch or tag name never is.
        const pin = item.ref && /^[0-9a-f]{7,40}$/i.test(item.ref) ? item.ref.toLowerCase() : null;
        const moved = !!pin && !rec.commit.toLowerCase().startsWith(pin) && !pin.startsWith(rec.commit.toLowerCase());
        const gone = rec.skills.some((s) => !fs.existsSync(path.join(project.root, ...s.path.split('/'), 'SKILL.md')));
        const left = item.names.some((n) => !isInstalled(project.root, rec, n) && !held.includes(n));
        status = moved || gone || left || !sameOmit(rec, item) || unreviewed(item.id, item.capabilities) ? 'update' : 'installed';
      }
      const todo = status === 'installed' ? [] : item.names.filter((n) => !held.includes(n));
      return { id: item.id, names: item.names, todo, skill: item.skill, source: item.source, ref: item.ref ?? (rec?.commit || null), capabilities: item.capabilities, status };
    });
}

/** True when a folder named `name` under the checkout holds a templated skill (SKILL.blade.php and the like). */
export function hasTemplate(checkout: string, name: string): boolean {
  const walk = (dir: string, depth: number): boolean => {
    if (depth > 8) return false;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === '.git' || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.name === name && fs.readdirSync(p).some((f) => /^SKILL\..+\.(php|njk|hbs|tmpl)$/.test(f))) return true;
      if (walk(p, depth + 1)) return true;
    }
    return false;
  };
  return fs.existsSync(checkout) && walk(checkout, 0);
}

/** Installed skills whose files changed (or vanished) since install. */
export function verifyInstalled(root: string): { changed: string[]; missing: string[]; total: number } {
  const out = { changed: [] as string[], missing: [] as string[], total: 0 };
  for (const rec of Object.values(readInstalled(root))) {
    for (const s of rec.skills) {
      out.total++;
      const abs = path.join(root, s.path);
      if (!fs.existsSync(abs)) out.missing.push(s.name);
      else if (hashPath(abs).sha256 !== s.sha256) out.changed.push(s.name);
    }
  }
  return out;
}
