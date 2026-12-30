// The skills a project's agents would use and do not have, each with its reason, and the ones a person refused.
import path from 'node:path';
import { memberId, resolveAll } from './capabilities.js';
import { enabledAgents, orgOf } from './company.js';
import { closedToAgents } from './preload.js';
import { saveProject, type ProjectContext } from './project.js';
import { heldSkills, readInstallProblems, type HeldSkill } from './skill-problems.js';
import { installPlan, isInstalled, readInstalled, wantedNames } from './skills-install.js';

/** by-hand: a source Deir cannot fetch; failed: the download failed; closed: only a person can run it. */
export type MissingReason = HeldSkill['why'] | 'closed' | 'declined' | 'by-hand' | 'failed' | 'not-installed';

export interface MissingSkillInfo {
  name: string;
  /** source#skill of the plan. */
  id: string;
  source: string;
  capabilities: string[];
  /** The agents that would use it, by name. */
  agents: string[];
  reason: MissingReason;
  /** For scan: what it found, each with its file and line. */
  findings?: string[];
  message?: string;
}

/** Every skill of the catalog this project's agents would use and cannot, with the reason. */
export function missingSkills(ctx: ProjectContext): MissingSkillInfo[] {
  const { project, company, home } = ctx;
  const done = readInstalled(project.root);
  const problems = readInstallProblems(home, orgOf(company), project.id);
  const agentsOf = (caps: string[]) => [...new Set(enabledAgents(company).filter((a) => a.capabilities.some((c) => caps.includes(c))).map((a) => a.name))];
  const out: MissingSkillInfo[] = [];
  for (const item of installPlan(project, company, home)) {
    const held = heldSkills(item, problems);
    const base = { id: item.id, source: item.source, capabilities: item.capabilities, agents: agentsOf(item.capabilities) };
    for (const name of item.names) {
      const have = isInstalled(project.root, done[item.id], name);
      const why = held.find((h) => h.name === name);
      if (have) {
        if (closedToAgents(path.join(project.root, ...have.path.split('/'), 'SKILL.md'))) out.push({ ...base, name, reason: 'closed' });
      } else if (item.kind === 'manual') out.push({ ...base, name, reason: 'by-hand', ...(item.note ? { message: item.note } : {}) });
      else if (why) out.push({ ...base, name, reason: why.why, ...(why.findings ? { findings: why.findings } : {}) });
      else {
        const p = problems[item.id];
        const failed = p && !p.skills && (p.ref ?? '') === (item.ref ?? '');
        out.push({ ...base, name, reason: failed ? 'failed' : 'not-installed', ...(failed ? { message: p.message } : {}) });
      }
    }
  }
  const declined = new Set(project.skills_declined ?? []);
  for (const r of resolveAll(project, company, home)) {
    for (const m of r.binding.skills) {
      for (const name of wantedNames(m.skill)) {
        if (declined.has(name) && !out.some((x) => x.name === name)) out.push({ name, id: memberId(m), source: m.source ?? '', capabilities: [r.id], agents: agentsOf([r.id]), reason: 'declined' });
      }
    }
  }
  return out;
}

/** Remember that a person does not want these skills in this project, or take that back. Unknown names throw. */
export function setSkillDeclined(ctx: ProjectContext, names: string[], declined: boolean): void {
  const { project, company, home } = ctx;
  const list = new Set(project.skills_declined ?? []);
  const known = new Set([...list, ...resolveAll(project, company, home).flatMap((r) => r.binding.skills.flatMap((m) => wantedNames(m.skill)))]);
  const unknown = names.filter((n) => !known.has(n));
  if (unknown.length) throw new Error(`not a skill of this project's catalog: ${unknown.join(', ')}`);
  for (const n of names) if (declined) list.add(n); else list.delete(n);
  if (list.size) project.skills_declined = [...list].sort();
  else delete project.skills_declined;
  saveProject(project);
}
