// Adding a project: stacks, staff, path and id checks, and POST /api/projects (apps/server/src/modules/
// organizations).
import { api, queryString, type ProjectRow, type Role } from '../../lib/api';

// ---- Stacks ----

export const LAYERS = ['frontend', 'backend', 'mobile', 'desktop', 'database', 'services', 'qa', 'devops', 'ai', 'cms', 'game'] as const;
export type Layer = (typeof LAYERS)[number];
export type Stack = Record<Layer, string[]>;

export interface CatalogStack {
  id: string;
  label: string;
  aliases: string[];
  icon: string;
  popular: boolean;
  layer: Layer;
  detectable: boolean;
}

export interface Catalog {
  count: number;
  total: number;
  layers: { layer: Layer; label: string; stacks: CatalogStack[] }[];
}

// ---- Adding a project ----

export interface SetupOrg {
  id: string;
  name: string;
  template: string;
  git_owner: string | null;
  projects: number;
  role: Role | null;
}

export interface SetupOptions {
  orgs: SetupOrg[];
  can_standalone: boolean;
  standalone_projects: number;
  host: 'windows' | 'wsl' | 'posix';
  catalog_total: number;
}

export interface PathCheck {
  given: string;
  style: 'windows' | 'unc' | 'wsl' | 'posix' | 'relative' | 'wsl-unc';
  normalized: string;
  local: string;
  register_as: string;
  host: 'windows' | 'wsl' | 'posix';
  absolute: boolean;
  exists: boolean;
  is_directory: boolean;
  is_git_repo: boolean;
  is_empty: boolean;
  has_deir: boolean;
  entries: number;
  problems: string[];
  notes: string[];
  registered?: { org: string | null; id: string; name: string }[];
}

export interface DetectedStack {
  id: string;
  label: string;
  layer: Layer;
  icon: string;
  evidence: string[];
}

export interface StaffSuggestion {
  role: string;
  name: string;
  department: string;
  description: string;
  runtime: string;
  enabled: boolean;
  suggested: boolean;
  reason: string;
}

export interface BudgetInput {
  mode: 'unlimited' | 'limited';
  monthly_usd?: number;
  daily_usd?: number;
}

export interface NewProjectBody {
  id: string;
  name: string;
  org: string | null;
  status: 'active' | 'planned' | 'new';
  repo: { path?: string; url?: string };
  stack?: Partial<Stack>;
  notes?: string;
  budget?: BudgetInput;
}

export const setup = {
  options: () => api<SetupOptions>('/api/project-setup/options'),
  catalog: () => api<Catalog>('/api/stacks'),
  validatePath: (path: string, org: string | null | undefined, signal?: AbortSignal) =>
    api<PathCheck>('/api/projects/validate-path', { method: 'POST', body: { path, ...(org !== undefined ? { org: org ?? 'none' } : {}) }, ...(signal ? { signal } : {}) }),
  detect: (path: string, org: string | null | undefined, signal?: AbortSignal) =>
    api<{ check: PathCheck; stack: Stack; detected: DetectedStack[]; empty: boolean }>(
      `/api/stacks/detect${queryString({ path, org: org === undefined ? undefined : org ?? 'none' })}`,
      signal ? { signal } : {},
    ),
  staff: (org: string | null, stack: Partial<Stack>, isNew: boolean, signal?: AbortSignal) =>
    api<{ org: string | null; staff: StaffSuggestion[]; suggested: number; total: number }>(
      `/api/project-setup/staff${queryString({ org: org ?? 'none', stack: JSON.stringify(stack), new: isNew ? 1 : undefined })}`,
      signal ? { signal } : {},
    ),
  idTaken: (id: string, signal?: AbortSignal) => api<{ id: string; taken: boolean; scopes: string[] }>(`/api/project-setup/id-taken${queryString({ id })}`, signal ? { signal } : {}),
  create: (body: NewProjectBody) => api<{ project: ProjectRow | null }>('/api/projects', { method: 'POST', body }),
};
