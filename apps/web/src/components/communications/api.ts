// Communications between agents: messages, threads, work spans (apps/server/src/modules/communications).
import { api, queryString } from '../../lib/api';

const e = encodeURIComponent;

// ---- Communications ----

export const COMM_KINDS = ['handoff', 'review', 'question', 'approval', 'block', 'status', 'decision', 'message'] as const;
export type CommKind = (typeof COMM_KINDS)[number];

export interface CommMessage {
  id: string;
  org: string | null;
  project: string;
  at: string;
  kind: CommKind;
  from: string;
  to: string | null;
  feature?: string;
  thread: string;
  text: string;
  files: string[];
  ref?: string;
  approval_kind?: string;
  event: string;
  status?: string;
  needs_you?: boolean;
  /** The Claude Code session it came from, by its name. */
  session_name?: string;
}

export interface WorkSpan {
  org: string | null;
  project: string;
  agent: string;
  state: 'running' | 'blocked' | 'waiting';
  start: string;
  end: string | null;
  feature?: string;
}

export interface CommAgent {
  key: string;
  name: string;
  department: string;
  department_name: string;
  department_name_ar?: string;
  department_colour?: string;
  description: string;
  runtime: string;
  order: number;
}

export interface PendingApproval {
  id: string;
  kind: string;
  title: string;
  feature?: string;
  requested_by: string;
  requested_at: string;
  org: string | null;
  project: string;
  canDecide: boolean;
}

export interface CommProject {
  org: string | null;
  org_name: string | null;
  id: string;
  name: string;
  features: { slug: string; title: string }[];
}

export interface CommsResponse {
  now: string;
  window: { since: string | null; until: string | null };
  messages: CommMessage[];
  more: boolean;
  history: { total: number; first: string | null; last: string | null };
  spans: WorkSpan[];
  approvals: PendingApproval[];
  agents: CommAgent[];
  organizations: { id: string; name: string }[];
  has_standalone: boolean;
  projects: CommProject[];
}

export interface ThreadResponse {
  thread: {
    id: string;
    org: string | null;
    org_name: string | null;
    project: string;
    project_name: string;
    feature: string | null;
    feature_title: string | null;
    title: string;
    participants: string[];
  };
  messages: CommMessage[];
  spans: WorkSpan[];
  agents: CommAgent[];
  approvals: PendingApproval[];
}

export interface CommsQuery {
  org?: string;
  project?: string;
  feature?: string;
  agent?: string;
  since?: string;
  until?: string;
  limit?: number;
}

export const comms = {
  list: (q: CommsQuery) => api<CommsResponse>(`/api/communications${queryString({ ...q })}`),
  thread: (id: string) => api<ThreadResponse>(`/api/communications/threads/${e(id)}`),
};
