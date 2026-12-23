// Calls and types of an organization's custom agents (apps/server/src/modules/agents), and the agent file
// the guided form writes. The server checks every file; the form only fills one in.
import { api } from '../../lib/api';
import type { DepartmentInfo } from '../work/api';

export type { DepartmentInfo } from '../work/api';

const e = encodeURIComponent;

export interface CustomAgent {
  role: string;
  name: string;
  slug: string;
  department: string;
  description: string;
  tier: string;
  tools: string[];
  disallowed_tools: string[];
  permission_mode: string;
  capabilities: string[];
  stack_layers: string[];
  writes: string[];
  enabled: boolean;
  text: string;
}

export interface AgentFileProblem {
  field: string;
  message: string;
}

export interface CustomAgentsData {
  can_manage: boolean;
  format: string;
  agents: CustomAgent[];
  problems: { file: string; problems: AgentFileProblem[] }[];
  existing: { role: string; name: string; department: string; description: string; custom: boolean }[];
  departments: DepartmentInfo[];
  /** The colours and icons a new department can have. */
  colours: string[];
  icons: string[];
  capabilities: string[];
  tools: string[];
  permission_modes: string[];
}

export const agentsApi = {
  list: (org: string) => api<CustomAgentsData>(`/api/companies/${e(org)}/agents`),
  save: (org: string, text: string, opts: { replace?: boolean; check?: boolean } = {}) =>
    api<{ agent: { role: string; name: string }; saved: boolean }>(`/api/companies/${e(org)}/agents`, { method: 'POST', body: { text, ...opts } }),
  fileOf: (org: string, role: string) => api<{ text: string }>(`/api/companies/${e(org)}/agents/${e(role)}/file`),
  remove: (org: string, role: string) => api<{ ok: true; role: string }>(`/api/companies/${e(org)}/agents/${e(role)}`, { method: 'DELETE' }),
  saveDepartment: (org: string, d: { id?: string; name: string; name_ar: string; colour: string; icon: string }) =>
    api<{ department: DepartmentInfo }>(`/api/companies/${e(org)}/departments`, { method: 'POST', body: d }),
  removeDepartment: (org: string, id: string) => api<{ ok: true }>(`/api/companies/${e(org)}/departments/${e(id)}`, { method: 'DELETE' }),
};

/** What the guided form collects (the dialog adds the department). */
export interface AgentForm {
  name: string;
  role: string;
  description: string;
  tier: string;
  capabilities: string[];
  writes: string;
  tools: string[];
  disallowed: string[];
  permission_mode: string;
  body: string;
}

/** A role id from a display name ("Data Analyst" -> "data-analyst"). */
export function roleFromName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

const list = (items: string[]) => `[${items.map((i) => JSON.stringify(i)).join(', ')}]`;

/** The agent file of a filled-in form (YAML frontmatter, strings quoted, then the instructions). */
export function agentFileFromForm(f: AgentForm): string {
  const lines = ['---', `role: ${JSON.stringify(f.role.trim())}`, `name: ${JSON.stringify(f.name.trim())}`, `description: ${JSON.stringify(f.description.trim())}`];
  lines.push(`tier: ${f.tier || 'sonnet'}`);
  if (f.tools.length) lines.push(`tools: ${list(f.tools)}`);
  if (f.disallowed.length) lines.push(`disallowed_tools: ${list(f.disallowed)}`);
  if (f.permission_mode && f.permission_mode !== 'default') lines.push(`permission_mode: ${f.permission_mode}`);
  if (f.capabilities.length) lines.push(`capabilities: ${list(f.capabilities)}`);
  const writes = f.writes.split(',').map((w) => w.trim()).filter(Boolean);
  if (writes.length) lines.push(`writes: ${list(writes)}`);
  lines.push('---', f.body.trim(), '');
  return lines.join('\n');
}

/** An agent file with a new role and name (for a copy of an existing agent). */
export function renameAgentFile(text: string, role: string, name: string): string {
  return text
    .replace(/^role:.*$/m, `role: ${JSON.stringify(role)}`)
    .replace(/^name:.*$/m, `name: ${JSON.stringify(name)}`);
}
