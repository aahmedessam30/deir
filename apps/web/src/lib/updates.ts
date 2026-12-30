// The Updates page's lists, without any drawing: which projects show for the search and the organization
// chosen, grouped by organization, and the sources an install of missing skills would download from.

export interface MissingSkill {
  id: string;
  names: string[];
  source: string;
  ref: string | null;
  update: boolean;
}

/** Why a skill the agents would use is not there. */
export type MissingReason = 'scan' | 'template' | 'not-in-source' | 'own-folder' | 'closed' | 'declined' | 'by-hand' | 'failed' | 'not-installed';

export interface MissingInfo {
  id: string;
  name: string;
  source: string;
  agents: string[];
  reason: MissingReason;
  findings?: string[];
  message?: string;
}

/** One project of GET /api/updates. */
export interface ProjectUpdate {
  org: string | null;
  org_name: string | null;
  id: string;
  name: string;
  files: { path: string; kind: 'add' | 'update' | 'remove' }[];
  /** The files that change when the missing skills are installed in the same update. */
  files_after: { path: string; kind: 'add' | 'update' | 'remove' }[];
  agents: { added: string[]; updated: string[]; removed: string[] };
  skills: MissingSkill[];
  /** Missing, but an install here would not add them (stopped by the scan, made by a package, or in an open pull request). */
  skills_held: number;
  /** Every skill the agents would use and do not have, with the reason. */
  missing: MissingInfo[];
  /** Skills Deir installed that nothing asks for any more, or that the person said no to. */
  extra: { name: string; why: 'not-asked' | 'declined' }[];
  /** Areas set to Deir's skills only. */
  catalog_only: string[];
  error: string | null;
  open_sessions: number;
  can_update: boolean;
  can_install: boolean;
}

export const updateKey = (p: Pick<ProjectUpdate, 'org' | 'id'>): string => `${p.org ?? ''}/${p.id}`;
export const isBehind = (p: ProjectUpdate): boolean => p.files.length > 0 || p.skills.length > 0 || !!p.error;
/** Shown among the projects that need a look: behind, or with leftovers or a choice to go back on. */
export const needsLook = (p: ProjectUpdate): boolean => isBehind(p) || p.extra.length > 0 || p.catalog_only.length > 0;
/** An update here has something to do, so it has a checkbox. */
export const canPick = (p: ProjectUpdate): boolean => p.can_update && (p.files.length > 0 || (p.can_install && p.skills.length + p.extra.length > 0));

export interface UpdateGroup {
  org: string | null;
  name: string;
  projects: ProjectUpdate[];
}

/** The projects that match, by organization (by name, standalone projects last). */
export function groupUpdates(projects: ProjectUpdate[], opts: { org?: string; q?: string; behindOnly?: boolean } = {}): UpdateGroup[] {
  const q = (opts.q ?? '').trim().toLowerCase();
  const groups = new Map<string, UpdateGroup>();
  for (const p of projects) {
    if (opts.org && p.org !== opts.org) continue;
    if (opts.behindOnly && !isBehind(p)) continue;
    if (q && ![p.id, p.name, p.org ?? '', p.org_name ?? ''].some((x) => x.toLowerCase().includes(q))) continue;
    const g = groups.get(p.org ?? '') ?? { org: p.org, name: p.org_name ?? p.org ?? '', projects: [] };
    g.projects.push(p);
    groups.set(p.org ?? '', g);
  }
  const list = [...groups.values()].sort((a, b) => (a.org === null ? 1 : b.org === null ? -1 : a.name.localeCompare(b.name)));
  for (const g of list) g.projects.sort((a, b) => Number(isBehind(b)) - Number(isBehind(a)) || a.id.localeCompare(b.id));
  return list;
}

export interface SkillSourceUse {
  source: string;
  refs: string[];
  skills: string[];
  projects: number;
}

/** Where the missing skills of these projects come from, the most used source first. */
export function skillSources(projects: ProjectUpdate[]): SkillSourceUse[] {
  const by = new Map<string, { refs: Set<string>; skills: Set<string>; projects: Set<string> }>();
  for (const p of projects)
    for (const s of p.skills) {
      const use = by.get(s.source) ?? { refs: new Set(), skills: new Set(), projects: new Set() };
      if (s.ref) use.refs.add(s.ref);
      s.names.forEach((n) => use.skills.add(n));
      use.projects.add(updateKey(p));
      by.set(s.source, use);
    }
  return [...by]
    .map(([source, u]) => ({ source, refs: [...u.refs], skills: [...u.skills].sort(), projects: u.projects.size }))
    .sort((a, b) => b.projects - a.projects || a.source.localeCompare(b.source));
}
