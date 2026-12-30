// The skills an agent loads from the start (Claude Code's `skills:` field in its agent file), at most
// MAX_PRELOADED_SKILLS: the ones a person chose, then the ones its card names (`preload:`). A card without that
// list gets one skill per capability in turn, optional capabilities that are on first. The renderer lists the
// ready ones; the dashboard also shows the ones that load once they are installed.
import fs from 'node:fs';
import path from 'node:path';
import { memberId, readLock, resolveAll, type ResolvedCapability } from './capabilities.js';
import { templateDir } from './company.js';
import type { ProjectContext } from './project.js';
import { readRepoSkills, repoSkillsFor, type RepoScan } from './repo-skills.js';
import { readInstalled, skillNames, type InstallRecord } from './skills-install.js';
import type { AgentDef, CapabilityLock, Company, Project } from './types.js';

/** Most skills preloaded into one agent: each one's full text is loaded every time the agent starts. */
export const MAX_PRELOADED_SKILLS = 3;

/** What the choice reads: the project's resolved capabilities, the lock, the repo's skills and the installed ones. */
export interface PreloadSource {
  company: Company;
  project: Project;
  capabilities: ResolvedCapability[];
  lock: CapabilityLock;
  repo?: RepoScan;
  /** Installed records, with only the skill folders still on disk. */
  installed?: InstallRecord[];
}

/** One skill an agent loads from the start. */
export interface PreloadEntry {
  name: string;
  capability: string;
  /** The catalog source, "Deir" for a skill that ships with it, or undefined for the repo's own skill. */
  source?: string;
  /** The pinned commit (the installed one when installed). */
  ref?: string;
  /** In .claude/skills and allowed now; otherwise it loads once installed. */
  ready: boolean;
}

/** A project's preload source, read from its files. */
export function preloadSource(ctx: ProjectContext): PreloadSource {
  const root = ctx.project.root;
  const onDisk = (p: string) => fs.existsSync(path.join(root, ...p.split('/'), 'SKILL.md'));
  return {
    company: ctx.company,
    project: ctx.project,
    capabilities: resolveAll(ctx.project, ctx.company, ctx.home),
    lock: readLock(root),
    repo: readRepoSkills(root),
    installed: Object.values(readInstalled(root)).map((r) => ({ ...r, skills: r.skills.filter((s) => onDisk(s.path)) })),
  };
}

const RTL_LANGUAGES = new Set(['ar', 'arc', 'ckb', 'dv', 'fa', 'he', 'ps', 'sd', 'ug', 'ur', 'yi']);

/** Whether a language of the project's screens (its own list, else the organization's) is written right to left. */
export function hasRtlUi(project: Pick<Project, 'languages'>, company: Pick<Company, 'languages'>): boolean {
  return (project.languages?.ui ?? company.languages.ui).some((l) => RTL_LANGUAGES.has(l.toLowerCase().split(/[-_]/)[0] ?? ''));
}

/** Skills that ship with Deir (the template's skills/ folder), by the agents that load them from the start. */
export function shippedSkills(agents: Pick<AgentDef, 'preload'>[], company: Pick<Company, 'template'>): { name: string; dir: string }[] {
  const names = new Set(agents.flatMap((a) => a.preload ?? []).map((p) => p.skill));
  return [...names].map((name) => ({ name, dir: path.join(templateDir(company.template), 'skills', name) })).filter((s) => fs.existsSync(path.join(s.dir, 'SKILL.md')));
}

/**
 * The skills to preload into an agent: only folders that are in .claude/skills now and allowed here (the
 * repo's own skills, or catalog skills Deir installed whose review is approved). With `pending`, skills that
 * would load once installed are kept too (ready: false); rejected skills, and ones the scan stopped that no
 * person allowed in, never are.
 */
export function preloadPlan(agent: Pick<AgentDef, 'capabilities' | 'preload'>, src: PreloadSource, opts: { pending?: boolean } = {}): PreloadEntry[] {
  const on = new Set(src.capabilities.filter((c) => c.optional).map((c) => c.id));
  const caps = [...agent.capabilities.filter((c) => on.has(c)), ...agent.capabilities.filter((c) => !on.has(c))];
  const perCap: PreloadEntry[][] = [];
  const chosen: PreloadEntry[][] = [];
  for (const cap of caps) {
    const r = src.capabilities.find((c) => c.id === cap);
    if (!r) continue;
    const own = src.repo ? repoSkillsFor(src.project, src.repo, cap) : [];
    if (own.length) {
      const present = (n: string) => !!src.repo?.skills.some((s) => s.kind === 'skill' && s.name === n && s.path.startsWith('.claude/skills/'));
      perCap.push(own.map((name) => ({ name, capability: cap, ready: present(name) })).filter((e) => e.ready || opts.pending));
      chosen.push(perCap[perCap.length - 1] ?? []);
      continue;
    }
    const locked = src.lock.capabilities[cap]?.skills ?? [];
    const list: PreloadEntry[] = [];
    const picked: PreloadEntry[] = [];
    for (const m of r.binding.skills) {
      const from = list.length;
      const l = locked.find((x) => memberId(x) === memberId(m) && (x.ref ?? '') === (m.ref ?? '') && (x.path ?? '') === (m.path ?? ''));
      if (l && (l.review === 'rejected' || l.scan.status === 'flagged')) continue;
      const rec = src.installed?.find((i) => i.id === memberId(m));
      const base = { capability: cap, ...(m.source ? { source: m.source } : {}) };
      if (l?.review === 'approved') {
        // A skill the scan flagged is installed only when a person allowed it, so it loads like the others.
        for (const s of rec?.skills ?? []) list.push({ ...base, name: s.name, ref: rec?.commit || m.ref, ready: true });
      }
      if (opts.pending) {
        const wanted = skillNames(m.skill);
        for (const name of wanted.length ? wanted : rec?.skills.map((s) => s.name) ?? [m.skill]) {
          if (!list.some((e) => e.name === name)) list.push({ ...base, name, ...(m.ref && m.ref !== 'to-pin' ? { ref: m.ref } : {}), ready: false });
        }
      }
      if (r.chosen?.includes(memberId(m))) picked.push(...list.slice(from));
    }
    perCap.push(list);
    chosen.push(picked);
  }
  if (!agent.preload) return inTurn(perCap);
  const shipped = shippedSkills([agent], src.company);
  const named = agent.preload
    .filter((p) => p.when !== 'rtl_ui' || hasRtlUi(src.project, src.company))
    .flatMap((p): PreloadEntry[] => {
      const e = perCap.flat().find((x) => x.name === p.skill);
      if (e) return [e];
      return shipped.some((s) => s.name === p.skill) ? [{ name: p.skill, capability: agent.capabilities[0] ?? '', source: 'Deir', ready: true }] : [];
    });
  return inTurn([[...inTurn(chosen), ...named]]);
}

/** One skill of each list in turn, without repeats, up to the limit. */
function inTurn(perCap: PreloadEntry[][]): PreloadEntry[] {
  const out: PreloadEntry[] = [];
  for (let round = 0; out.length < MAX_PRELOADED_SKILLS && perCap.some((l) => l.length > round); round++) {
    for (const list of perCap) {
      const e = list[round];
      if (e && !out.some((o) => o.name === e.name) && out.length < MAX_PRELOADED_SKILLS) out.push(e);
    }
  }
  return out;
}
