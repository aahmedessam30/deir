// Typed calls and types for the Features page and one feature's page (apps/server/src/modules/features).
import { api, type Mode } from '../../lib/api';
import { projectBase, type Approval } from '../work/api';

const e = encodeURIComponent;

export type Verdict = 'PASS' | 'FAIL' | null;
export type FeatureOrigin = 'claude_code' | 'terminal';

export interface CriterionFacts {
  id: string;
  /** Null on a server the project does not share its text with. */
  text: string | null;
  red: boolean;
  test: 'pass' | 'fail' | 'missing';
  review: Verdict;
  qa: Verdict;
}

export interface RoundFacts {
  round: number;
  result: 'PASS' | 'FAIL';
  at: string;
  fails: { ac: string; by: string; reason: string | null }[];
}

export interface FeatureFacts {
  criteria: CriterionFacts[];
  round: number;
  failed_rounds: number;
  limit: number;
  stopped_at: string | null;
  rounds: RoundFacts[];
  brief: string | null;
  plan: string | null;
  origin: FeatureOrigin | null;
}

/** One row of the Features page. */
export interface FeatureListRow {
  org: string | null;
  org_name: string | null;
  project: string;
  project_name: string;
  slug: string;
  title: string;
  kind: string;
  lane: string;
  stage: string;
  state: 'done' | 'blocked' | 'waiting' | 'working' | 'idle';
  created_at: string;
  updated_at: string;
  done_at: string | null;
  spent_usd: number;
  criteria: { total: number; passed: number; failed: number; open: string[]; failing: string[]; untested: number };
  round: number;
  failed_rounds: number;
  stopped: boolean;
  /** The G1, G2 and GD approvals that wait for a person. */
  waiting: { id: string; kind: string; requested_at: string }[];
  working: { role: string; name: string; status: string; since: string }[];
  origin: FeatureOrigin | null;
  /** Server mode: the laptop the item runs on. */
  laptop: { name: string; online: boolean; last_seen_at: string | null } | null;
}

export interface FeatureList {
  mode: Mode;
  features: FeatureListRow[];
  projects: { org: string | null; org_name: string | null; id: string; name: string }[];
}

export interface FeatureDetail extends FeatureListRow {
  mode: Mode;
  facts: FeatureFacts;
  text_shared: boolean;
  synced: boolean;
  team: { role: string; name: string }[];
  /** `earlier`: asked for before the item started again; `withdrawn`: closed when its kind changed. */
  approvals: (Approval & { canDecide: boolean; decided_by_name: string | null; earlier?: boolean; withdrawn?: boolean })[];
  criteria_locked: string | null;
  kind_change: KindChange;
  can: { approve: boolean; edit_criteria: boolean; resume: boolean; change_kind: boolean };
}

/** One kind the item could become, with the lane it runs on in its project. */
export interface KindChoice {
  kind: string;
  lane: string;
  allowed: boolean;
  /** Why the project does not allow it. */
  reason: string | null;
}

export interface KindChange {
  /** Who set the kind, when a person did; null: Horus chose it, or (synced) not known. */
  set_by_name: string | null;
  /** When the item last started again because its kind changed. */
  restarted_at: string | null;
  /** Why the kind can no longer change here; null while it can. */
  blocked: string | null;
  choices: KindChoice[];
}

const base = (org: string | null, project: string, feature: string) => `${projectBase(org, project)}/features/${e(feature)}`;

export const featuresApi = {
  list: () => api<FeatureList>('/api/features'),
  get: (org: string | null, project: string, feature: string) => api<FeatureDetail>(base(org, project, feature)),
  /** One approval for the criteria and the plan: every pending G1 and G2 of the item. */
  decide: (org: string | null, project: string, feature: string, decision: 'approve' | 'reject', note?: string) =>
    api<{ decided: Approval[] }>(`${base(org, project, feature)}/approve`, { method: 'POST', body: { decision, ...(note ? { note } : {}) } }),
  /** New text for a criterion, a new one (no id), or removing it (text null). */
  changeCriterion: (org: string | null, project: string, feature: string, change: { id?: string; text: string | null }) =>
    api<FeatureFacts>(`${base(org, project, feature)}/criteria`, { method: 'POST', body: change }),
  resume: (org: string | null, project: string, feature: string) => api<{ limit: number }>(`${base(org, project, feature)}/resume`, { method: 'POST' }),
  /** A new kind before the build starts: the item starts again on the new kind's lane. */
  changeKind: (org: string | null, project: string, feature: string, kind: string) =>
    api<{ kind: string; lane: string; stage: string; withdrawn: string[]; moved_to: string | null }>(`${base(org, project, feature)}/kind`, { method: 'POST', body: { kind } }),
};
