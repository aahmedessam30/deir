import { api } from '../../lib/api';
import type { ProjectUpdate } from '../../lib/updates';
import type { SkillInstallJob } from '../work/api';

export interface UpdateCounts {
  projects: number;
  outdated: number;
  missing_skills: number;
}

export const updatesApi = {
  counts: () => api<{ counts: UpdateCounts }>('/api/updates?counts=1'),
  /** `fresh` compares every project again; without it only the ones that changed, and those compared over 5 minutes ago. */
  list: (fresh: boolean) => api<{ counts: UpdateCounts; projects?: ProjectUpdate[] }>(`/api/updates${fresh ? '?fresh=1' : ''}`),
  /** One step: a backup, the skills to install (item ids) and to remove (names), then the agents. */
  apply: (org: string | null, project: string, skills: { install: string[]; remove: string[] }) =>
    api<{ ok: true; changed: number; backup: string | null; installed: string[]; removed: string[]; problems: SkillInstallJob['problems'] }>('/api/updates/apply', { method: 'POST', body: { org, project, ...skills } }),
  /** Reads the project's skills and Deir's again where it was set to Deir's only. */
  both: (org: string | null, project: string) => api<{ ok: true; areas: string[] }>('/api/updates/both', { method: 'POST', body: { org, project } }),
};
