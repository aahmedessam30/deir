// Calls and types of an organization's custom agents (apps/server/src/modules/agents).
import { api } from '../../lib/api';
import type { DepartmentInfo } from '../work/api';
import type { Draft } from './agent-file-text';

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
  ai: {
    tools: AiTool[];
    /** The tool and model new agents of this organization start with, when one was saved. */
    default: { tool: string; model: string } | null;
    /** The office runs on the reader's own computer, so an AI tool there can write the instructions. */
    can_write: boolean;
  };
}

/** An AI tool agents can run on, now or later. */
export interface AiTool {
  id: string;
  name: string;
  /** What a person types in a terminal to start it. */
  command: string;
  works: boolean;
  installed: boolean;
  site?: string;
  models: { id: string; name: string; note: string; note_ar: string; suggested: boolean }[];
}

/** An agent file the server read and found right. */
export interface CheckedAgent {
  role: string;
  name: string;
  description: string;
  department: string;
  tier: string;
  tools: string[];
  disallowedTools: string[];
  permissionMode: string;
  body: string;
}

export const agentsApi = {
  list: (org: string) => api<CustomAgentsData>(`/api/companies/${e(org)}/agents`),
  save: (org: string, text: string, opts: { replace?: boolean; check?: boolean; remember?: { tool: string; model: string } } = {}) =>
    api<{ agent: CheckedAgent; saved: boolean }>(`/api/companies/${e(org)}/agents`, { method: 'POST', body: { text, ...opts } }),
  /** The instructions of an agent, written from the answers by an AI tool on this computer. Saves nothing. */
  write: (org: string, body: { answers: Pick<Draft, 'name' | 'job' | 'reads' | 'gives' | 'never' | 'may'>; tool: string; model: string }, signal: AbortSignal) =>
    api<{ text: string }>(`/api/companies/${e(org)}/agents/write`, { method: 'POST', body, signal }),
  fileOf: (org: string, role: string) => api<{ text: string }>(`/api/companies/${e(org)}/agents/${e(role)}/file`),
  remove: (org: string, role: string) => api<{ ok: true; role: string }>(`/api/companies/${e(org)}/agents/${e(role)}`, { method: 'DELETE' }),
  saveDepartment: (org: string, d: { id?: string; name: string; name_ar: string; colour: string; icon: string }) =>
    api<{ department: DepartmentInfo }>(`/api/companies/${e(org)}/departments`, { method: 'POST', body: d }),
  removeDepartment: (org: string, id: string) => api<{ ok: true }>(`/api/companies/${e(org)}/departments/${e(id)}`, { method: 'DELETE' }),
};
