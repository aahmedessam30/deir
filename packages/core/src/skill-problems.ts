// Why skills of the plan did not install, kept on this computer (DEIR_HOME/cache/skills-problems) until they do.
import fs from 'node:fs';
import path from 'node:path';
import { orgOf } from './company.js';
import { readJson, writeJson } from './util/fs.js';
import type { InstallItem, InstallResult } from './skills-install.js';
import type { Company, Project } from './types.js';

/** One skill an install left out. own-folder: another skill of that name is already in the project. */
export interface HeldSkill {
  name: string;
  why: 'scan' | 'template' | 'not-in-source' | 'own-folder';
  /** For scan: what it found, each with its file and line. */
  findings?: string[];
}

/** Why a skill of the plan did not install the last time, kept until it installs. */
export interface InstallProblem {
  /** flagged: the scan found risky text (installs only once a human allows it); template: its package renders
   * it in the project (Laravel Boost's SKILL.blade.php); other: not found, failed to fetch, ... */
  kind: 'flagged' | 'template' | 'other';
  message: string;
  /** For flagged: each skill the scan stopped, with what it found. */
  flagged?: { name: string; findings: string[] }[];
  /** The skills left out, one by one. */
  skills?: HeldSkill[];
  /** The version it was tried at: another one is tried again. */
  ref?: string;
}

/** What a result says about the skills it left out, or null when everything asked for is there. */
export function installProblem(r: InstallResult): InstallProblem | null {
  const skills: HeldSkill[] = [
    ...r.flagged.map((f): HeldSkill => ({ name: f.name, why: 'scan', findings: f.findings })),
    ...r.missing.map((name): HeldSkill => ({ name, why: r.templates.includes(name) ? 'template' : 'not-in-source' })),
    ...r.conflicts.map((name): HeldSkill => ({ name, why: 'own-folder' })),
  ];
  if (r.status === 'up-to-date' || (r.status === 'installed' && !skills.length)) return null;
  const kept = { ...(skills.length ? { skills } : {}), ...(r.item.ref ? { ref: r.item.ref } : {}) };
  if (r.flagged.length) return { kind: 'flagged', message: `the scan stopped ${r.flagged.map((f) => f.name).join(', ')}: read it, then allow it`, flagged: r.flagged, ...kept };
  if (r.templates.length) return { kind: 'template', message: r.message ?? '', ...kept };
  const why = r.missing.length ? `not in the source: ${r.missing.join(', ')}` : r.conflicts.length ? `the project already has a skill of that name: ${r.conflicts.join(', ')}` : r.status;
  return { kind: 'other', message: r.message ?? why, ...kept };
}

function problemsFile(home: string, org: string | null, project: string): string {
  return path.join(home, 'cache', 'skills-problems', `${org ?? '_'}__${project}.json`);
}

export function readInstallProblems(home: string, org: string | null, project: string): Record<string, InstallProblem> {
  const v = readJson(problemsFile(home, org, project), {}) as Record<string, InstallProblem>;
  return v && typeof v === 'object' ? v : {};
}

/** Keep what these installs left out, and forget the problems of the ones that are complete now. */
export function keepInstallProblems(project: Project, company: Company, home: string, results: InstallResult[]): void {
  const org = orgOf(company);
  const all = readInstallProblems(home, org, project.id);
  for (const r of results) {
    // Nothing was tried: what is known about it still holds.
    if (r.status === 'up-to-date' && r.held) continue;
    const p = r.status === 'manual' ? null : installProblem(r);
    if (p) all[r.item.id] = p;
    else delete all[r.item.id];
  }
  const f = problemsFile(home, org, project.id);
  if (!Object.keys(all).length) fs.rmSync(f, { force: true });
  else writeJson(f, all);
}

/** The skills of an item that an install would leave out again, until a person acts or its version changes. */
export function heldSkills(item: Pick<InstallItem, 'id' | 'ref'>, problems: Record<string, InstallProblem>): HeldSkill[] {
  const p = problems[item.id];
  return p?.skills && (p.ref ?? '') === (item.ref ?? '') ? p.skills : [];
}
