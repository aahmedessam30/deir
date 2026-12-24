// The project page's three tabs, each its own URL: Overview at the project's own address (so old links land
// on it), Team at .../team and Settings at .../settings. Any other last segment shows Overview.
import { paths } from '../../lib/paths.js';

export type ProjectTab = 'overview' | 'team' | 'settings';

export const PROJECT_TABS: { id: ProjectTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'team', label: 'Team' },
  { id: 'settings', label: 'Settings' },
];

/** The tab named by the URL's last segment; anything unknown is Overview. */
export function projectTabOf(segment: string | undefined): ProjectTab {
  return segment === 'team' || segment === 'settings' ? segment : 'overview';
}

export function projectTabPath(org: string | null, project: string, tab: ProjectTab): string {
  const base = paths.project(org, project);
  return tab === 'overview' ? base : `${base}/${tab}`;
}

/** The parts of the project overview the tab signs read. */
export interface TabSignsInput {
  approvals: { status: string }[];
  agents: { enabled: boolean }[];
  repo_skills?: { flows: { decided: boolean }[] } | null;
  config?: { stack_pending?: boolean } | null;
}

/**
 * Overview: every approval waiting here, budget raises included (they sit in the Budget card). Team: the
 * agents switched on. Settings: whether a choice waits there (a flow not chosen yet, or a stack proposal).
 */
export function tabSigns(data: TabSignsInput): { waiting: number; agentsOn: number; settingsWaits: boolean } {
  return {
    waiting: data.approvals.filter((a) => a.status === 'pending').length,
    agentsOn: data.agents.filter((a) => a.enabled).length,
    settingsWaits: (data.repo_skills?.flows ?? []).some((f) => !f.decided) || data.config?.stack_pending === true,
  };
}
