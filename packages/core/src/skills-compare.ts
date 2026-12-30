// What a project would look like with its missing skills installed, worked out without installing or fetching
// anything: from the files in the project and the sources downloaded before. "deir skills compare" shows it.
import fs from 'node:fs';
import path from 'node:path';
import { memberId, readLock, resolveAll } from './capabilities.js';
import { orgOf } from './company.js';
import { closedToAgents } from './preload.js';
import type { ProjectContext } from './project.js';
import { frontMatter } from './repo-skills.js';
import { heldSkills, readInstallProblems } from './skill-problems.js';
import { scanSkill } from './skill-scan.js';
import { findSkillFolders, hasTemplate, installPlan, isInstalled, parseGithubSource, readInstalled, type InstallItem, type InstallRecord } from './skills-install.js';
import { readText } from './util/fs.js';
import type { CapabilityLock, SkillLockEntry } from './types.js';

/** About how many tokens a text is: its bytes by four, which also fits text in Arabic (two bytes a letter). */
export function aboutTokens(text: string): number {
  return Math.round(Buffer.byteLength(text, 'utf8') / 4);
}

/** The size of a skill's SKILL.md, which is what loads; null when the file is not on this computer. */
export function skillTokens(dir: string | null | undefined): number | null {
  const file = dir ? path.join(dir, 'SKILL.md') : '';
  return file && fs.existsSync(file) ? aboutTokens(readText(file)) : null;
}

/** The name and description of a skill, which every session lists whether or not it loads the skill. */
export function listedTokens(dir: string): number {
  const file = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(file) || closedToAgents(file)) return 0;
  const fm = frontMatter(readText(file));
  return aboutTokens(`${fm.name || path.basename(dir)}: ${fm.description ?? ''}`);
}

const TEMPLATE = 'template';

/** The folder of a skill in a source downloaded before at the version the catalog pins; null when it is not there, "template" when its package renders it. */
function downloaded(home: string, item: InstallItem, name: string): string | null {
  const gh = parseGithubSource(item.source);
  if (!gh || !item.ref) return null;
  const at = path.join(home, 'cache', 'skills', `${gh.owner}__${gh.repo}`, item.ref);
  const found = findSkillFolders(item.subpath ? path.join(at, item.subpath) : at);
  return (found.find((f) => f.folder === name) ?? found.find((f) => f.name === name))?.dir ?? (hasTemplate(at, name) ? TEMPLATE : null);
}

export interface AfterInstall {
  installed: InstallRecord[];
  lock: CapabilityLock;
  /** The folder of each skill of the catalog on this computer; null when it was never downloaded. */
  dirs: Map<string, string | null>;
}

/** The project's install records and lock as an install of everything offered would leave them. */
export function afterInstall(ctx: ProjectContext): AfterInstall {
  const { project, company, home } = ctx;
  const done = readInstalled(project.root);
  const problems = readInstallProblems(home, orgOf(company), project.id);
  const dirs = new Map<string, string | null>();
  const installed: InstallRecord[] = [];
  for (const item of installPlan(project, company, home).filter((i) => i.kind === 'github')) {
    const held = heldSkills(item, problems).map((h) => h.name);
    const rec = done[item.id];
    const skills: InstallRecord['skills'] = [];
    for (const name of item.names) {
      const have = isInstalled(project.root, rec, name);
      const mine = have ? path.join(project.root, ...have.path.split('/')) : null;
      // An installed copy at another version is replaced, when the new one is there to look at.
      const next = have && rec?.commit === item.ref ? null : downloaded(home, item, name);
      if (!mine && (held.includes(name) || next === TEMPLATE)) continue;
      const stopped = next === TEMPLATE || (next !== null && scanSkill(next, item.omit).status === 'flagged');
      if (stopped && !mine) continue;
      const dir = next && !stopped ? next : mine;
      if (dir && closedToAgents(path.join(dir, 'SKILL.md'))) continue;
      const folder = have?.name ?? name;
      dirs.set(folder, dir);
      skills.push({ name: folder, path: dir ?? '', sha256: '', scan: { status: 'clean', findings: [] }, ...(folder === name ? {} : { asked: name }) });
    }
    installed.push({ id: item.id, skill: item.skill, source: item.source, capabilities: item.capabilities, commit: item.ref ?? '', skills, installed_at: '' });
  }
  const lock = readLock(project.root);
  const capabilities: CapabilityLock['capabilities'] = { ...lock.capabilities };
  for (const r of resolveAll(project, company, home)) {
    const old = capabilities[r.id];
    const skills = r.binding.skills.map((m): SkillLockEntry =>
      old?.skills.find((s) => memberId(s) === memberId(m) && (s.ref ?? '') === (m.ref ?? ''))
        ?? { ...m, sha256: '', hash_of: 'descriptor', review: 'approved', scan: { status: 'not-scanned', findings: [] }, locked_at: '' });
    capabilities[r.id] = { label: old?.label ?? r.id, review: 'approved', locked_at: old?.locked_at ?? '', skills };
  }
  return { installed, lock: { ...lock, capabilities }, dirs };
}
