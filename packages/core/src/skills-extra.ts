// Skills Deir installed that nothing asks for any more: listed for the person first, removed only when they say so
// (the Updates page), with a copy kept. A folder that git tracks, that was edited, that a person chose, or that is
// not in .claude/skills is never one of them.
import fs from 'node:fs';
import path from 'node:path';
import { catalogMembers, loadCapabilities, memberId, resolveCapability } from './capabilities.js';
import { allAgents } from './company.js';
import { git } from './git.js';
import type { ProjectContext } from './project.js';
import { chosenSkills } from './skill-choices.js';
import { forgetInstalled, readInstalled, wantedNames } from './skills-install.js';
import { hashPath } from './util/hash.js';

export interface ExtraSkill {
  name: string;
  /** not-asked: no area of the catalog asks for it for this project; declined: the person said no to it. */
  why: 'not-asked' | 'declined';
}

export function extraSkills(ctx: ProjectContext): ExtraSkill[] {
  const { project, company, home } = ctx;
  const declined = new Set(project.skills_declined ?? []);
  const wanted = new Set(allAgents(company).flatMap((a) => chosenSkills(a, project, company)));
  // Every area counts, used now or not: one that is switched off may be switched on again.
  const installed = readInstalled(project.root);
  const catalog = catalogMembers(company.template);
  for (const def of loadCapabilities(project, company, home).values())
    for (const m of resolveCapability(def, project.stack)?.binding.skills ?? []) {
      for (const n of wantedNames(m.skill)) wanted.add(n);
      // Of a pack a person chose by hand every skill that is there stays: the agents use them (askedFor).
      if (!catalog.has(memberId(m))) for (const s of installed[memberId(m)]?.skills ?? []) wanted.add(s.name);
    }
  const out: ExtraSkill[] = [];
  for (const s of Object.values(installed).flatMap((r) => r.skills)) {
    const names = [s.name, ...(s.asked ? [s.asked] : [])];
    const no = names.some((n) => declined.has(n));
    if (!no && names.some((n) => wanted.has(n))) continue;
    // A person read this one and let it in although the scan stopped it.
    if (!no && s.scan.status === 'flagged') continue;
    const dir = skillFolder(project.root, s);
    if (!dir || hashPath(dir).sha256 !== s.sha256) continue;
    const tracked = git(project.root, ['ls-files', '--', s.path]);
    // No answer from git is not a no.
    if (tracked.status !== 0 || tracked.stdout) continue;
    out.push({ name: s.name, why: no ? 'declined' : 'not-asked' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The folder of an installed skill when it is a real one directly in .claude/skills (the record may come from git). */
function skillFolder(root: string, s: { name: string; path: string }): string | null {
  if (!/^[\w.-]+$/.test(s.name) || /^\.+$/.test(s.name) || s.path !== `.claude/skills/${s.name}`) return null;
  const dir = path.join(root, '.claude', 'skills', s.name);
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null;
}

/** Remove skills that extraSkills lists now; any other name is refused, and then nothing is removed. */
export function removeExtraSkills(ctx: ProjectContext, names: string[]): string[] {
  const extra = new Set(extraSkills(ctx).map((e) => e.name));
  const other = names.filter((n) => !extra.has(n));
  if (other.length) throw new Error(`not a skill Deir may remove here: ${other.join(', ')}`);
  for (const n of names) fs.rmSync(path.join(ctx.project.root, '.claude', 'skills', n), { recursive: true, force: true });
  if (names.length) forgetInstalled(ctx.project.root, names);
  return names;
}
