import { api } from '../../lib/api';
import type { ProjectUpdate } from '../../lib/updates';

export interface UpdateCounts {
  projects: number;
  outdated: number;
  missing_skills: number;
}

export const updatesApi = {
  counts: () => api<{ counts: UpdateCounts }>('/api/updates?counts=1'),
  /** `fresh` compares every project again; without it only the ones that changed, and those compared over 5 minutes ago. */
  list: (fresh: boolean) => api<{ counts: UpdateCounts; projects?: ProjectUpdate[] }>(`/api/updates${fresh ? '?fresh=1' : ''}`),
  apply: (org: string | null, project: string) => api<{ ok: true; changed: number; backup: string | null }>('/api/updates/apply', { method: 'POST', body: { org, project } }),
};
