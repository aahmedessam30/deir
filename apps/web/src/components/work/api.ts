// Typed calls and types for the work screens (home, organization, project, feature, approvals, budget,
// skills, settings, add organization). The routes are in apps/server/src/modules, one module per screen
// or group.
import { api, type Mode, type Role } from '../../lib/api';

const e = encodeURIComponent;

export type BudgetMode = 'unlimited' | 'limited';
export interface BudgetPolicy {
  mode: BudgetMode;
  monthly_usd?: number;
  daily_usd?: number;
  per_agent?: { daily_usd?: number; monthly_usd?: number };
}

export type ApprovalKind = 'G1' | 'G2' | 'GD' | 'skill' | 'budget' | 'stack' | 'release' | 'marketing' | 'other';

export interface Approval {
  id: string;
  kind: ApprovalKind;
  title: string;
  feature?: string;
  ref?: string;
  data?: Record<string, unknown>;
  requested_by: string;
  requested_at: string;
  /** withdrawn: Deir closed it when the item started again; nobody decided it. */
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  decided_at?: string;
  source?: 'chat' | 'dashboard' | 'cli' | 'server';
  decided_by?: string;
  note?: string;
}

/** An approval with where it lives and whether the person may decide it. */
export interface ApprovalRow extends Approval {
  company: string | null;
  project: string;
  org_name?: string | null;
  feature_title?: string | null;
  canDecide: boolean;
}

export type Stack = Partial<Record<string, string[]>>;

export interface WorkingAgent {
  role: string;
  name: string;
  status: 'ready' | 'working';
  feature: string;
  title: string;
  stage: string;
  lane: string;
  since: string;
  note?: string;
}

export interface BlockedAgent {
  role: string;
  name: string;
  feature: string;
  title: string;
  status: string;
  at: string;
  note?: string;
}

export interface ProjectView {
  id: string;
  name: string;
  org: string | null;
  org_name: string | null;
  role: Role | null;
  status: string;
  registry_status: string | null;
  cloned: boolean;
  initialized: boolean;
  /** On a server: a project shown from what linked laptops synced (null otherwise). */
  synced?: SyncedSource | null;
  url: string | null;
  notes: string | null;
  stack: Stack | null;
  /** The core stack, for the Stack card (language, framework, database and cache, tests, CI and infra). */
  core_stack: Stack | null;
  /** The Stack card row by row: the runtime, then each layer, with labels and versions. */
  stack_card?: { layer: string; label: string; items: { id: string; label: string; version?: string }[] }[];
  features: { total: number; in_flight: number; done: number; blocked: number; waiting: number };
  release: string | null;
  working: WorkingAgent[];
  blocked: BlockedAgent[];
  pending_approvals: number;
  budget: BudgetPolicy;
  budget_summary: string;
  budget_source: 'registry' | 'project.yaml' | 'none';
  spent_today_usd: number;
  spent_month_usd: number;
  daily_limit_usd: number | null;
  monthly_limit_usd: number | null;
  stop_day: number | null;
  blocked_by_budget: string | null;
  can_manage_budget: boolean;
}

export interface OrgSummary {
  id: string;
  name: string;
  template: string;
  git_owner: { owner: string; kind: 'user' | 'org' } | null;
  role: Role | null;
  can_manage: boolean;
  can_manage_budget: boolean;
  budget: BudgetPolicy;
  budget_summary: string;
  spent_today_usd: number;
  spent_month_usd: number;
  monthly_limit_usd: number | null;
  daily_limit_usd: number | null;
  stop_day: number | null;
  pending_approvals: number;
  blocked: number;
  agents: number;
  enabled_agents: number;
  departments: number;
  projects: ProjectView[];
}

export interface ActivityEvent {
  at: string;
  type: string;
  actor?: string;
  feature?: string;
  data?: Record<string, unknown>;
  company: string | null;
  org_name: string | null;
  project: string;
  actor_name: string | null;
  feature_title: string | null;
}

export interface HomeData {
  mode: Mode;
  user: { id: string; name: string; workspaceOwner: boolean };
  stats: {
    done_this_week: number;
    in_progress: number;
    in_progress_by_org: Record<string, number>;
    waiting_on_you: number;
    gates_waiting: number;
    blocked: number;
    blocked_projects: string[];
    agents_working: number;
    working_projects: number;
    spend_today_usd: number;
    spend_month_usd: number;
  };
  needs_you: { approvals: ApprovalRow[]; blocked: (BlockedAgent & { company: string | null; org_name: string | null; project: string })[] };
  working: (WorkingAgent & { company: string | null; org_name: string | null; project: string })[];
  organizations: OrgSummary[];
  standalone: ProjectView[];
  shared: ProjectView[];
  activity: ActivityEvent[];
  can_add_org: boolean;
}

/** A department as the server sends it; the optional fields are those of one the organization added itself. */
export interface DepartmentInfo {
  id: string;
  name: string;
  name_ar?: string;
  colour?: string;
  icon?: string;
  custom?: boolean;
}

export interface OrgAgent {
  role: string;
  name: string;
  description: string;
  tier: string;
  runtime: string;
  enabled: boolean;
  perRelease: boolean;
  custom?: boolean;
  /** How many of the organization's projects it works in. */
  projects: number;
  working: { project: string; feature: string; title: string; stage: string }[];
  spent_month_usd: number;
}

export interface OrgOverviewData extends Omit<OrgSummary, 'departments'> {
  can_manage_members: boolean;
  can_add_project: boolean;
  departments: (DepartmentInfo & { agents: OrgAgent[] })[];
}

export interface FeatureRow {
  slug: string;
  title: string;
  kind: 'feature' | 'fix' | 'docs' | 'design';
  lane: string;
  size: 'small' | 'large';
  affects: string[];
  stage: string;
  branch: string;
  release?: string;
  created_at: string;
  updated_at: string;
  gates: Record<string, string>;
  agents: Record<string, { status: string; at: string; note?: string }>;
  state: 'done' | 'blocked' | 'waiting' | 'working' | 'idle';
  /** When it was done (its first shipped release or merged PR); null while it is not. */
  done_at: string | null;
  /** What it cost so far, in all. */
  spent_usd: number;
}

/** One work item's cost, and the most it may cost. */
export interface FeatureCost {
  feature: string;
  spent_usd: number;
  input_tokens: number;
  output_tokens: number;
  agents: { role: string; name: string; usd: number }[];
  days: { day: string; usd: number }[];
  /** The limit as set, and with approved raises; null when unlimited. */
  max_usd: number | null;
  limit_usd: number | null;
  synced: boolean;
  can_manage_budget: boolean;
}

export interface Release {
  version: string;
  title: string;
  status: 'draft' | 'shipped';
  features: string[];
  marketing: 'none' | 'requested' | 'done';
  created_at: string;
  shipped_at?: string;
}

export interface ProjectAgent {
  role: string;
  name: string;
  department: string;
  /** The department's id (its office room colour). */
  department_id?: string;
  description: string;
  tier: string;
  runtime: string;
  enabled: boolean;
  /** Off here because this project does not need it (its stack, or a department left off). */
  unstaffed?: boolean;
  /** A core agent (research, QA, docs): disabled and restored here rather than removed and added. */
  core?: boolean;
  custom?: boolean;
  perRelease: boolean;
  spent_today_usd: number;
  spent_month_usd: number;
}

export interface LaneInfo {
  name: string;
  description: string;
  gates: string[];
  steps: string[];
}

export interface ProjectOverview {
  project: ProjectView;
  config: { lanes: { allowed: string[]; default_for: Record<string, string> }; has_ui: boolean; runtimes: string[]; stack_pending: boolean } | null;
  features: FeatureRow[];
  /** The project's spend that belongs to no work item. */
  unlinked_spend_usd: number;
  releases: Release[];
  approvals: (Approval & { canDecide: boolean })[];
  org_budget: { budget: BudgetPolicy; summary: string } | null;
  lanes: LaneInfo[];
  agents: ProjectAgent[];
  can: { swap: boolean; edit: boolean; manage: boolean; manage_budget: boolean; sync?: boolean };
  /** Local mode: whether this laptop is linked to a server and sends this project to it (null on a server). */
  sync?: ProjectSync | null;
  repo?: RepoInfo | null;
  repo_skills?: RepoSkillsView | null;
  departments?: DepartmentView[];
  guard?: GuardView | null;
}

/** Who synced a project to the server, and when it last changed. */
export interface SyncedSource {
  devices: number;
  people: string[];
  last_at: string | null;
  /** The server has its own clone too, which is not what is shown. */
  server_copy?: boolean;
}

/** Whether a project goes up to the linked server. */
export interface ProjectSync {
  linked: boolean;
  on: boolean;
  /** The text of its features' criteria and plan goes up too (off by default). */
  share_text: boolean;
}

/** Who set a guard rule: Deir's default, the team (.deir/project.yaml) or this computer (.deir/local.yaml). */
export type GuardSource = 'default' | 'project' | 'local';

/** A project's guard rules ("deir guard show"). */
export interface GuardView {
  source: 'project' | 'default';
  protected_branches: string[];
  branch_sources: Record<string, GuardSource>;
  rules: { id: string; label: string; on: boolean; default_on: boolean; source: GuardSource }[];
  extra: { pattern: string; why: string; source: GuardSource }[];
  /** Rules .deir/local.yaml tries to allow while they are on (no effect). */
  ignored: string[];
  error?: string;
}

/** The clone on this machine: remote, branches, last commit, distance from its upstream. */
export interface RepoInfo {
  path: string;
  remote: string | null;
  web_url: string | null;
  default_branch: string | null;
  current_branch: string | null;
  last_commit: { sha: string; subject: string; author: string; date: string } | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  changed_files: number;
}

export type FlowMode = 'deir' | 'repo' | 'merge';
export interface FlowComparison {
  flow: 'feature' | 'fix';
  repo: string[];
  mode: FlowMode;
  decided: boolean;
  recommended: FlowMode;
  /** The comparison by stable keys, which the dashboard words in its own language. */
  repo_facts?: { key: string; value?: string }[];
  deir_facts?: string[];
  reason_key?: string;
  /** The same in English, as the terminal prints it: shown for a key this dashboard does not know. */
  repo_strengths: string[];
  deir_strengths: string[];
  reason: string;
}
export interface RepoSkill {
  name: string;
  path: string;
  kind: 'skill' | 'command' | 'agent';
  description: string;
  capability?: string;
  conventions?: true;
  flow?: 'feature' | 'fix';
  tracked?: boolean;
}
export interface RepoSkillsView {
  skills: RepoSkill[];
  tools: { speckit: boolean; constitution?: string; agents_md: boolean; claude_md: boolean };
  covers: Record<string, string[]>;
  flows: FlowComparison[];
  skill_sources: Record<string, 'repo' | 'catalog' | 'both'>;
}
export interface DepartmentView extends DepartmentInfo {
  /** The project's own setting: true (on), false (off) or null (the default). */
  setting: boolean | null;
  on: boolean;
  per_release: boolean;
}

export interface GraphNode {
  id: string;
  type: 'agent' | 'file' | 'gate' | 'human';
  label: string;
  status: string;
  step?: string;
  role?: string;
}
export interface GraphEdge {
  from: string;
  to: string;
  kind: 'reads' | 'writes' | 'gate' | 'handoff';
  observed: boolean;
}
export interface FeatureGraph {
  company: string | null;
  project: string;
  feature: string;
  lane: string;
  stage: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface BudgetProject extends ProjectView {
  pending_raises: ApprovalRow[];
  agents: { role: string; name: string; runtime: string; tier: string; enabled: boolean; spent_today_usd: number; spent_month_usd: number }[];
}

export interface BudgetOverview {
  today: string;
  days_in_month: number;
  totals: { spend_today_usd: number; spend_month_usd: number; limits_set: number; nearest_stop: { org: string | null; project: string; day: number | null } | null };
  organizations: (Omit<OrgSummary, 'projects'> & { projects: BudgetProject[] })[];
  standalone: BudgetProject[];
  shared: BudgetProject[];
}

export interface SkillRow {
  skill: string;
  source?: string;
  ref?: string;
  license?: string;
  path?: string;
  sha256?: string;
  hash_of?: 'content' | 'descriptor';
  scan?: { status: 'clean' | 'flagged' | 'not-scanned'; findings: string[] };
  review: 'approved' | 'pending-review' | 'rejected' | 'unlocked';
  approval_id?: string | null;
  locked_at?: string;
}

export interface CapabilityRow {
  id: string;
  description: string;
  via: string;
  review: 'approved' | 'pending-review' | 'rejected' | 'unlocked';
  skills: SkillRow[];
  used_by: { role: string; name: string }[];
  pending: ApprovalRow[];
}

export interface SkillsProject {
  org: string | null;
  org_name: string | null;
  project: string;
  name: string;
  can_swap: boolean;
  can_decide: boolean;
  verify: { ok: boolean; changed: string[]; rebound: string[]; unlocked: string[]; pending: string[]; flagged: string[] };
  /** Skills on disk ("deir skills install"): counts, and installed skills whose files changed or vanished. */
  installed: { total: number; changed: string[]; missing: string[]; sources_planned: number; sources_installed: number; manual: string[] };
  capabilities: CapabilityRow[];
  pending: ApprovalRow[];
  /** The repo's own skills, commands and agents (they win over the catalog for the capabilities they cover). */
  repo?: Omit<RepoSkillsView, 'flows'>;
}

export interface SkillSource {
  url: string;
  added_by: 'catalog' | 'human';
  added_at?: string;
  note?: string;
}

export interface SkillProposal {
  id: string;
  source: string;
  name: string;
  description: string;
  stars?: number;
  installs?: number;
  license?: string;
  updated_at?: string;
  skill?: string;
  registries: string[];
  queries: string[];
  projects: string[];
  status: 'proposed' | 'accepted' | 'rejected';
  found_at: string;
  capability?: string;
  approval_id?: string;
}

export interface DiscoveryData {
  sources: SkillSource[];
  can_manage_sources: boolean;
  proposals: SkillProposal[];
}

export interface DiscoveryRun {
  project: string;
  queries: string[];
  found: SkillProposal[];
  errors: string[];
}

export interface RuntimeUse {
  id: 'claude-code' | 'codex' | 'generic';
  agents: { org: string; org_name: string; role: string; name: string }[];
}

/** The runtimes alone (GET /api/settings/runtimes), which a paired phone may read too. */
export interface RuntimesData {
  mode: Mode;
  runtimes: RuntimeUse[];
}

export interface SettingsData {
  mode: Mode;
  user: { id: string; name: string; workspaceOwner: boolean };
  runtimes: RuntimeUse[];
  sources: { source: string; skills: string[]; projects: string[]; pinned: number; unpinned: number }[];
}

export interface TemplateSummary {
  id: string;
  label: string;
  agents: number;
  enabledAgents: number;
  departments: { id: string; name: string; agents: { role: string; name: string; enabled: boolean; perRelease: boolean }[] }[];
}

/** One skill Deir can fetch for a project, and where it stands. */
export interface SkillInstallItem {
  /** source#skill: what the install route takes. */
  id: string;
  names: string[];
  capabilities: string[];
  /** owner/repo for GitHub sources. */
  source: string;
  ref: string | null;
  status: 'new' | 'update' | 'installed' | 'in-pr';
  agents: { role: string; name: string; department: string; department_index: number; department_colour?: string }[];
  /** Why it did not install the last time, until it does. */
  problem: SkillInstallProblem | null;
}

/** flagged: the scan stopped it until a person allows it; template: its package makes it in the project. */
export interface SkillInstallProblem {
  kind: 'flagged' | 'template' | 'other';
  message: string;
  flagged?: { name: string; findings: string[] }[];
}

/** An install started from the dashboard. */
export interface SkillInstallJob {
  id: string;
  mode: 'branch' | 'local';
  ids: string[];
  total: number;
  done: number;
  current: string | null;
  status: 'running' | 'done' | 'failed';
  installed: string[];
  problems: ({ id: string } & SkillInstallProblem)[];
  branch: string | null;
  pushed: boolean;
  pr_url: string | null;
  compare_url: string | null;
  message: string | null;
  started_at: string;
}

export type SkillBranchBlock = 'git_exclude' | 'ignored' | 'no_commit' | 'detached' | 'no_remote';

/** A tool the stack expects that the project lacks; a person runs its commands in the project. */
export interface MissingStackTool {
  stack: string;
  stack_label: string;
  name: string;
  commands: string[];
  /** The stack's files are in the repo, so the commands can run now. */
  ready: boolean;
  /** Skills still to install that come from the tool's own repository. */
  skills: number;
}

/** What the install panel needs: the skills, how they may be saved, and an install still running. */
export interface SkillInstallState {
  items: SkillInstallItem[];
  pr: { url: string; branch: string } | null;
  modes: ('branch' | 'local')[];
  /** The modes this device may use (a phone: the branch only). */
  phone_modes: ('branch' | 'local')[];
  git_exclude: boolean;
  /** Why a branch and pull request is not offered here, or null. */
  branch_block: SkillBranchBlock | null;
  /** Tools the project's stack expects that it lacks (Laravel without Laravel Boost), with what to run. */
  missing_tools: MissingStackTool[];
  can_install: boolean;
  running: SkillInstallJob | null;
}

/** The project page's Skills card. */
export interface ProjectSkillsCard {
  install: SkillInstallState;
  installed_count: number;
  last_installed_at: string | null;
  max_per_agent: number;
  /** The owner or an admin, at the computer (false on a phone). */
  can_switch: boolean;
  agents: {
    role: string;
    name: string;
    department: string;
    department_index: number;
    department_colour?: string;
    skills: { name: string; capability: string; source: string | null; ref: string | null; installed: boolean }[];
  }[];
  optional: { id: string; description: string; skills: string[]; on: boolean; on_by_default: boolean; used_by: { role: string; name: string }[] }[];
}

export interface SkillInput {
  skill: string;
  source: string;
  ref?: string;
  path?: string;
}

/** The API base of one project: of an organization, or standalone. */
export function projectBase(org: string | null, project: string): string {
  return org ? `/api/companies/${e(org)}/projects/${e(project)}` : `/api/projects/${e(project)}`;
}

export const workApi = {
  home: () => api<HomeData>('/api/home'),
  activity: (q: { org?: string | null; project?: string; feature?: string; limit?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.org !== undefined) p.set('org', q.org ?? 'none');
    if (q.project) p.set('project', q.project);
    if (q.feature) p.set('feature', q.feature);
    if (q.limit) p.set('limit', String(q.limit));
    const s = p.toString();
    return api<{ events: ActivityEvent[] }>(`/api/activity${s ? `?${s}` : ''}`);
  },
  orgOverview: (org: string) => api<OrgOverviewData>(`/api/companies/${e(org)}/overview`),
  projectOverview: (org: string | null, project: string) => api<ProjectOverview>(`${projectBase(org, project)}/overview`),
  /** One agent, or a whole department, on or off for every project of the organization. */
  setOrgStaff: (org: string, target: { role: string } | { department: string }, on: boolean) =>
    api<{ ok: true; changed: string[] }>(`/api/companies/${e(org)}/staff`, { method: 'POST', body: { ...target, on } }),
  setRole: (org: string | null, project: string, role: string, on: boolean) =>
    api<{ ok: true }>(`${projectBase(org, project)}/staff`, { method: 'POST', body: { role, on } }),
  setFlow: (org: string | null, project: string, flow: 'feature' | 'fix', mode: FlowMode) =>
    api<{ ok: true }>(`${projectBase(org, project)}/flows`, { method: 'POST', body: { flow, mode } }),
  setProjectSync: (org: string | null, project: string, change: { on?: boolean; share_text?: boolean }) =>
    api<ProjectSync>(`${projectBase(org, project)}/sync`, { method: 'POST', body: change }),
  graph: (org: string | null, project: string, feature: string) => api<FeatureGraph>(`${projectBase(org, project)}/features/${e(feature)}/graph`),
  featureCost: (org: string | null, project: string, feature: string) => api<FeatureCost>(`${projectBase(org, project)}/features/${e(feature)}/cost`),
  setFeatureLimit: (org: string | null, project: string, feature: string, maxUsd: number | null) =>
    api<{ max_usd: number | null }>(`${projectBase(org, project)}/features/${e(feature)}/budget`, { method: 'PUT', body: maxUsd === null ? { mode: 'unlimited' } : { mode: 'limited', max_usd: maxUsd } }),
  approvals: (status?: 'pending' | 'approved' | 'rejected') => api<ApprovalRow[]>(`/api/approvals${status ? `?status=${status}` : ''}`),
  decide: (id: string, decision: 'approve' | 'reject', note?: string) =>
    api<Approval>(`/api/approvals/${e(id)}/decide`, { method: 'POST', body: { decision, ...(note ? { note } : {}) } }),
  budget: () => api<BudgetOverview>('/api/budget/overview'),
  setOrgBudget: (org: string, policy: BudgetPolicy) => api<{ budget: BudgetPolicy; summary: string }>(`/api/companies/${e(org)}/budget`, { method: 'PUT', body: policy }),
  setProjectBudget: (org: string | null, project: string, policy: BudgetPolicy) =>
    api<{ budget: BudgetPolicy; summary: string }>(`${projectBase(org, project)}/budget`, { method: 'PUT', body: policy }),
  skills: () => api<{ projects: SkillsProject[] }>('/api/skills'),
  swapSkill: (org: string | null, project: string, cap: string, body: { skills: SkillInput[]; description?: string; member?: string; stack?: string } | (SkillInput & { description?: string; member?: string })) =>
    api<{ approval: Approval }>(`${projectBase(org, project)}/capabilities/${e(cap)}/swap`, { method: 'POST', body }),
  addSkill: (org: string | null, project: string, cap: string, skill: SkillInput) =>
    api<{ approval: Approval }>(`${projectBase(org, project)}/capabilities/${e(cap)}/skills`, { method: 'POST', body: skill }),
  skillsCard: (org: string | null, project: string) => api<ProjectSkillsCard>(`${projectBase(org, project)}/skills`),
  installSkills: (org: string | null, project: string, ids: string[], mode: 'branch' | 'local', allowFlagged: string[] = []) =>
    api<{ job: SkillInstallJob }>(`${projectBase(org, project)}/skills/install`, { method: 'POST', body: allowFlagged.length ? { ids, mode, allow_flagged: allowFlagged } : { ids, mode } }),
  declineSkills: (org: string | null, project: string, names: string[], declined: boolean) =>
    api<{ ok: true; declined: string[] }>(`${projectBase(org, project)}/skills/decline`, { method: 'POST', body: { names, declined } }),
  installJob: (org: string | null, project: string, id: string) => api<{ job: SkillInstallJob }>(`${projectBase(org, project)}/skills/install/${e(id)}`),
  setOptionalSkill: (org: string | null, project: string, cap: string, on: boolean) =>
    api<{ ok: true; capability: string; on: boolean }>(`${projectBase(org, project)}/optional-skills/${e(cap)}`, { method: 'POST', body: { on } }),
  discovery: () => api<DiscoveryData>('/api/skills/discovery'),
  discover: (org: string | null, project: string) => api<DiscoveryRun>('/api/skills/discover', { method: 'POST', body: { org, project } }),
  acceptProposal: (id: string, body: { org: string | null; project: string; capability: string; skill: string; ref?: string }) =>
    api<{ proposal: SkillProposal; approval: Approval }>(`/api/skills/proposals/${e(id)}/accept`, { method: 'POST', body }),
  rejectProposal: (id: string) => api<SkillProposal>(`/api/skills/proposals/${e(id)}/reject`, { method: 'POST' }),
  addSource: (url: string, note?: string) => api<SkillSource>('/api/skills/sources', { method: 'POST', body: { url, ...(note ? { note } : {}) } }),
  removeSource: (url: string) => api<{ removed: boolean }>(`/api/skills/sources?url=${e(url)}`, { method: 'DELETE' }),
  settings: () => api<SettingsData>('/api/settings'),
  runtimes: () => api<RuntimesData>('/api/settings/runtimes'),
  templates: () => api<{ templates: TemplateSummary[]; default: string }>('/api/templates'),
  createOrg: (body: { id: string; name: string; template?: string; git_owner?: string; git_owner_kind?: 'user' | 'org'; budget?: BudgetPolicy }) =>
    api<{ id: string; name: string }>('/api/companies', { method: 'POST', body }),
};
