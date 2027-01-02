// Domain types of Deir. Everything here is stored as YAML, Markdown or JSONL files.
import type { TypeFacts, TypeLimit } from './design-type.js';
import type { GuardConfig } from './guard-config.js';

/**
 * Layers a project stack is described by (see data/stacks.yaml). devops covers infra and hosting, ai
 * covers AI/ML libraries and vector databases, cms covers CMS and e-commerce platforms. services covers
 * the services the app talks to: realtime, queues, search, storage, mail, push, payments, monitoring
 * (no agent is staffed for them).
 */
export const LAYERS = ['frontend', 'backend', 'mobile', 'desktop', 'database', 'services', 'qa', 'devops', 'ai', 'cms', 'game'] as const;
export type Layer = (typeof LAYERS)[number];

/** Display names of the layers (for the catalog and the office). */
export const LAYER_LABELS: Readonly<Record<Layer, string>> = {
  frontend: 'Frontend',
  backend: 'Backend',
  mobile: 'Mobile',
  desktop: 'Desktop',
  database: 'Database',
  services: 'Services',
  qa: 'QA and testing',
  devops: 'DevOps / infra',
  ai: 'AI / ML',
  cms: 'CMS / e-commerce',
  game: 'Game',
};

/** A project stack: stack ids per layer, e.g. { backend: ['laravel'] }. */
export type Stack = Record<Layer, string[]>;

/** Model tier of an agent; adapters map it to a runtime's model name. */
export type ModelTier = 'opus' | 'sonnet' | 'haiku';

/** Runtimes an agent can be rendered for. */
export type RuntimeId = 'claude-code' | 'codex' | 'generic';
export const RUNTIMES: readonly RuntimeId[] = ['claude-code', 'codex', 'generic'];

/** Which skills an area uses where the project has its own: only those, only Deir's, or both. */
export const AREA_SKILLS = ['repo', 'catalog', 'both'] as const;
export type AreaSkills = (typeof AREA_SKILLS)[number];

/** One agent (an employee) of a company, after template, company and roster overrides. */
export interface AgentDef {
  /** Stable role id, e.g. "backend-builder". */
  role: string;
  /** Display name, e.g. "Ptah". */
  name: string;
  /** Lowercase file-safe form of the name, e.g. "ptah". */
  slug: string;
  department: string;
  description: string;
  /** The model: one of its tool's models, or one of their versions (data/ai-tools.yaml). */
  tier: string;
  /** The effort level its tool runs it at; unset: the tool's own default. */
  effort?: string;
  /** Tool names for runtimes that take a tool list (Claude Code). Empty = inherit all. */
  tools: string[];
  /** Stack layers this agent works on ("all" = every layer). */
  stackLayers: string[];
  /** Capability ids this agent uses (see capabilities.yaml). */
  capabilities: string[];
  /** The skills its own file names to start with (an agent a person added); built-in roles have theirs in skill-order.yaml. */
  startSkills?: string[];
  /** Files this agent writes in a feature folder. */
  writes: string[];
  /** The AI tool it runs on. */
  runtime: RuntimeId;
  /** What Deir itself would use, when a person chose this built-in agent's tool or model (roster.yaml). */
  deirChoice?: { runtime: RuntimeId; tier: string };
  enabled: boolean;
  /** Runs once per release (marketing), not per feature. */
  perRelease: boolean;
  /** Set when the agent is on the roster but not staffed on this project (project.yaml "agents"). */
  unstaffed?: boolean;
  /** Switched off for the whole organization (its roster, or the custom agent's file): no project can switch it on. */
  scopeOff?: boolean;
  /** Card body with {{placeholders}}. */
  body: string;
  /** A custom agent: added by a human from an agent file in the scope's agents/ folder. */
  custom?: boolean;
  /** Tools the agent may never use (Claude Code disallowedTools). */
  disallowedTools?: string[];
  /** Claude Code permission mode; unset is the default mode. */
  permissionMode?: 'default' | 'plan';
}

/** The colours and icons a department of the organization's own can have; the web app draws them (office/floor-config.ts). */
export const DEPARTMENT_COLOURS = [
  'teal', 'cyan', 'blue', 'steel', 'indigo', 'violet', 'pink', 'raspberry',
  'red', 'orange', 'sand', 'amber', 'olive', 'green', 'mint', 'slate',
] as const;
export type DepartmentColour = (typeof DEPARTMENT_COLOURS)[number];
export const DEPARTMENT_ICONS = [
  'headset', 'phone', 'handshake', 'cart', 'megaphone', 'target', 'rocket', 'chart',
  'wallet', 'calculator', 'receipt', 'scale', 'users', 'recruit', 'gear', 'checklist',
  'truck', 'warehouse', 'factory', 'wrench', 'research', 'bulb', 'data', 'ai',
  'code', 'server', 'shield', 'phone-app', 'games', 'palette', 'pen', 'camera',
  'video', 'translate', 'news', 'book', 'education', 'health', 'heart', 'calendar',
  'travel', 'food', 'property', 'bank', 'globe', 'leaf', 'gift', 'partners',
] as const;
export type DepartmentIcon = (typeof DEPARTMENT_ICONS)[number];

export interface Department {
  id: string;
  name: string;
  /** The organization's own departments only: the Arabic name, colour and icon (built-in ones are drawn by the web app). */
  name_ar?: string;
  colour?: DepartmentColour;
  icon?: DepartmentIcon;
  custom?: boolean;
  agents: AgentDef[];
}

/** A budget is either unlimited (the default) or limited. Spend is recorded in the ledger either way. */
export const BUDGET_MODES = ['unlimited', 'limited'] as const;
export type BudgetMode = (typeof BUDGET_MODES)[number];

/** Optional caps for each agent (applied only when set). */
export interface AgentCaps {
  daily_usd?: number;
  monthly_usd?: number;
}

/**
 * Budget of an organization or a project. `{ mode: unlimited }` never blocks. `{ mode: limited }` has a
 * monthly cap and an optional daily cap; over a cap, every tool call stops until the human approves a
 * raise in chat. `per_agent` caps are optional in both modes and apply only when set.
 */
export interface BudgetPolicy {
  mode: BudgetMode;
  monthly_usd?: number;
  daily_usd?: number;
  per_agent?: AgentCaps;
}

/** A model family with its own price. */
export type PriceFamily = ModelTier | 'fable';
/** The organization's own prices (USD per million tokens). A family that is not here has Anthropic's list price of each model. */
export type PriceTable = Partial<Record<PriceFamily, { input: number; output: number }>>;

export interface Company {
  /** Organization id; "" for the workspace scope of standalone projects (see `standalone`). */
  id: string;
  /**
   * True for the workspace scope: the roster and template that standalone projects (no organization)
   * use, from DEIR_HOME/workspace/. Its budget is always unlimited: a standalone project has only its own.
   */
  standalone?: boolean;
  name: string;
  /** The organization's defaults for its projects; a project's own choice wins (see Project). */
  skill_sources?: Record<string, AreaSkills>;
  agent_skills?: Record<string, string[]>;
  template: string;
  approvers: string[];
  languages: { docs: string; ui: string[]; chat: string };
  budget: BudgetPolicy;
  /** True when company.yaml still has the old per_*_daily_* keys, which are no longer read. */
  budgetLegacy?: boolean;
  prices: PriceTable;
  departments: Department[];
  /** Custom agent files of this scope that could not be used, with their problems. */
  customAgentProblems?: { file: string; problems: { field: string; message: string }[] }[];
  /** DEIR_HOME/companies/<id> */
  dir: string;
}

/** What a work item is. Horus classifies each request; the human can override it. */
export const WORK_KINDS = ['feature', 'fix', 'docs', 'design'] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** Lanes a project allows, and the default lane for each kind of work item. */
export interface LaneConfig {
  allowed: string[];
  default_for: Record<WorkKind, string>;
}

/** Lifecycle of a project's code: "new" has no code yet (no stack detection), "active" has code. */
export const PROJECT_PHASES = ['new', 'active'] as const;
export type ProjectPhase = (typeof PROJECT_PHASES)[number];

/** .deir/project.yaml */
export interface ProjectConfig {
  /** Organization id, or null for a standalone project (workspace level, no organization). */
  company: string | null;
  id: string;
  name: string;
  /** "new" (no code yet) or "active". */
  status: ProjectPhase;
  stack: Stack;
  /** Set while the stack waits for the architect's proposal and the human's "stack" approval. */
  stack_proposed_by?: 'architect';
  has_ui: boolean;
  lanes: LaneConfig;
  runtimes: RuntimeId[];
  /**
   * The agents (roles) staffed on this project, chosen from its stack like "Add project" does
   * (suggestStaff). Roster agents not listed are off here. Absent = every enabled agent of the roster
   * (projects set up before staffing existed). Per-release agents follow the roster, not this list.
   */
  agents?: string[];
  /**
   * The guard rules of this project: protected branches and the configurable rules switched on or off
   * (see guard-config.ts). Absent: Deir's defaults (main and master protected; no force push, reset --hard,
   * discarding changes or deploys).
   */
  guard?: GuardConfig;
  /** The limits for what is measured on a design that the owner lets this project go over, each with the reason ("deir design allow"). */
  type_limits_allowed?: Partial<Record<TypeLimit, { reason: string; by: string; at: string }>>;
  /**
   * Which flow the agents follow when the repo has its own (a feature flow, an issue flow): "deir" (Deir's
   * lanes only), "repo" (the repo's flow, Deir records it) or "merge" (Deir's steps and approvals, run with
   * the repo's tools and rules). Absent: not decided yet (agents use "merge", the recommended default).
   */
  flows?: Partial<Record<'feature' | 'fix', 'deir' | 'repo' | 'merge'>>;
  /** Per capability, where the project has skills of its own: only those (repo), only Deir's (catalog), or both (the default). */
  skill_sources?: Record<string, AreaSkills>;
  /** Per role, the skills a person chose for it to start with, in order. */
  agent_skills?: Record<string, string[]>;
  /** Skills of the catalog a person does not want here: never offered, never used. */
  skills_declined?: string[];
  /** Optional capabilities switched on here (capabilities.yaml marks them `optional: true`). */
  optional_capabilities?: string[];
  /** Optional capabilities switched off here, kept even for those that are on by default ("deir cap off"). */
  optional_capabilities_off?: string[];
  /** Departments switched on or off for this project only (e.g. { marketing: true }). */
  departments?: Record<string, boolean>;
  /** Roles left out of a department that is switched on here, by department (e.g. { marketing: [marketer] }). */
  agents_off?: Record<string, string[]>;
  /** Languages of this project's screens, when they are not the organization's (e.g. { ui: [ar, en] }). */
  languages?: { ui: string[] };
  /**
   * A team repo where Deir's files stay out of git: "deir sync" lists the files it made (and .deir/) in
   * .git/info/exclude, which is local to this clone and shared by its worktrees (never .gitignore).
   */
  git_exclude?: boolean;
  /**
   * Preview link per feature, as a template: {slug}, {branch} and {branch_slug} are filled in, for example
   * "https://{branch_slug}.preview.example.com" or "http://{slug}.myapp.test". A feature's own preview_url wins.
   */
  preview?: string;
  /**
   * The heavy commands of this project, run one session at a time under the heavy lock ("deir heavy run").
   * Absent: Deir's defaults (full test suites, builds, Docker, Playwright). An empty list switches the check off.
   */
  heavy?: string[];
  /**
   * The repo's own heavy lock file, when its own flow has one (an absolute path, e.g. D:/work/.heavy-suite-api.lock).
   * Deir takes that same file with its own, so there is one lock for both flows.
   */
  heavy_lock?: string;
  /**
   * "none": the Definition of Done asks for build, lint and type check rows instead of test suites;
   * "present": always ask for the suites. Unset: found from the repo (test-framework.ts).
   */
  tests?: 'none' | 'present';
  /** Project budget from .deir/project.yaml (a budget in the DEIR_HOME registry wins over it). */
  budget?: BudgetPolicy;
  /** True when project.yaml still has the old per_*_daily_* keys, which are no longer read. */
  budgetLegacy?: boolean;
}

export interface Project extends ProjectConfig {
  /** Absolute path of the repository root. */
  root: string;
}

/** A registered project in DEIR_HOME/companies/<org>/projects.yaml (or DEIR_HOME/workspace/projects.yaml when standalone). */
export interface ProjectEntry {
  id: string;
  name: string;
  /** Path of the local clone as it was given (Windows, WSL, macOS or Linux form); empty when not cloned yet. */
  path: string;
  /** The same path normalized (forward slashes, resolved dots; see ospath.ts). Stored next to `path`. */
  path_normalized?: string;
  /** The path to use on this machine (Windows <-> WSL translated when needed). Computed, never stored. */
  local_path?: string;
  /** Remote URL of the repo, when known (from a workspace file). */
  url?: string;
  /** active (being worked on) or planned (not started; the repo may not exist yet). */
  status?: ProjectStatus;
  notes?: string;
  /** Stack declared in a workspace file; the stack in .deir/project.yaml is detected from the code. */
  stack?: Partial<Stack>;
  /** Project budget set in DEIR_HOME (workspace file or "deir budget set"); wins over project.yaml. */
  budget?: BudgetPolicy;
  /** True when `path` is set and exists on this machine. Computed, never stored. */
  cloned?: boolean;
}

export const PROJECT_STATUSES = ['active', 'planned', 'new'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export type GateState = 'pending' | 'approved' | 'rejected' | 'pass' | 'fail';

export interface AgentProgress {
  status: 'ready' | 'working' | 'done' | 'blocked' | 'failed' | 'stopped';
  at: string;
  note?: string;
}

/** .deir/features/<slug>/status.json: a convenience view; approvals.jsonl stays authoritative. */
export interface FeatureStatus {
  slug: string;
  title: string;
  /** feature, fix, docs or design: decided by Horus from the request, overridable by the human. */
  kind: WorkKind;
  lane: string;
  /** small (default) or large; a lane's optional gates (G2 in the fix lane) apply to large items only. */
  size: 'small' | 'large';
  /** Layers the item touches (fix lane: QA evidence is needed for these layers only). Empty = whole stack. */
  affects: Layer[];
  stage: string;
  branch: string;
  release?: string;
  /** Where this feature can be tried (a deploy preview, a local URL); set by "deir feature preview". */
  preview_url?: string;
  /** The step after which the work stops until the human says to go on ("deir feature pause --after spec"). */
  pause_after?: string;
  /** The most this item may cost in all, and when the human set it; absent = unlimited. */
  budget?: { max_usd: number; set_at: string };
  /** The runner's record of the tests-first loop (see runner.ts); absent until QA records the first tests. */
  run?: RunState;
  /** Where the item was started: in a Claude Code session (an agent ran "deir feature new") or in a terminal. */
  origin?: FeatureOrigin;
  /** When the item last started again from its lane's first step (its kind changed); approvals asked before it no longer count. */
  restarted_at?: string;
  /** Which of Deir's checks the item started with (ITEM_RULES in features.ts); absent on older items, which keep theirs. */
  rules?: number;
  /** When each reviewer's PASS was accepted, on a change Deir saw (review-change.ts). */
  reviewed?: Record<string, string>;
  /** A reviewer's PASS that was refused: why, and how often for that reason. */
  refused?: Record<string, { why: 'empty' | 'unknown'; times: number; attempt: string; at: string }>;
  /** The item's documents were here before the item was: they came with git, from another computer. */
  found?: boolean;
  /** What the pictures of the built pages show, as this computer saw it (built-pages.ts); never in a file of the repo. */
  pictures?: {
    /** QA's: `ui` is the state of the UI files they show, `shown` a hash of the pictures, or "none". */
    built?: { at: string; ui?: string; shown: string };
    /** The critic's last look, and how many there were. */
    seen?: { shown: string; looks: number; text: string };
  };
  /** The design critic's looks at the design, and the skills opened for it (design-look.ts); only on this computer. */
  design?: {
    /** The critic's turn now: what the design showed when it began. */
    look?: { state: string; agent: string; /** The screens whose first-screen picture they opened. */ first?: string[] };
    /** The last look: what it was of, its review (hash), how many without a yes, and whether the design changed meanwhile. */
    seen?: { state: string; text: string; looks: number; moved?: true };
    opened?: Record<string, string[]>;
    /** The project's type rules when the item started (type-rules.ts). */
    rules?: { commit?: string; files: Record<string, string> };
    /** What was measured on each picture in design/, for the picture and the page they were measured on (design-type.ts). */
    type?: Record<string, { view: 'desktop' | 'phone'; picture: string; page?: { file: string; hash: string }; facts: TypeFacts }>;
  };
  /** Where the item's change starts (item-base.ts); absent until its work has a branch, and on older items. */
  base?: ItemBase;
  /** Who set the kind, when a person did (a user id; "local" for the person at this laptop). Absent: Horus chose it. */
  kind_set_by?: string;
  /** Opened since a change to money, sign-in or permissions needs a full security review; absent on older items. */
  full_review?: true;
  /** A person let such a change through without it, for the files it had then. */
  review_skipped?: { by: string; at: string; reason: string; files: string[]; unread?: true };
  created_at: string;
  updated_at: string;
  gates: Record<string, GateState>;
  agents: Record<string, AgentProgress>;
}

/** Where the change of a work item starts, and how Deir knows. */
export interface ItemBase {
  /** The branch the work was made from, when known. */
  branch?: string;
  commit: string;
  /** The branch the work is on. */
  head: string;
  /** Deir made the branch, git's log of it, the project's own base branch, or named by hand. */
  how: 'session' | 'log' | 'project' | 'set';
  at: string;
}

/** Where a work item was started. Older items have none. */
export const FEATURE_ORIGINS = ['claude_code', 'terminal'] as const;
export type FeatureOrigin = (typeof FEATURE_ORIGINS)[number];

/** A per-criterion verdict of a reviewer: "- AC-2: FAIL: <reason>" in review.md or qa.md. */
export interface AcVerdict {
  verdict: 'PASS' | 'FAIL';
  reason: string;
}

/**
 * The tests-first loop of one work item: the test files QA wrote before the build (with their hashes), the
 * failing (RED) run per criterion, the recorded reasons for changing those tests, the per-criterion review
 * verdicts and the review rounds. Kept with the item's status; only the deir CLI writes it.
 */
export interface RunState {
  /** Test files written before the build: repo-relative path -> sha256 of the content (line endings normalised). */
  tests: Record<string, string>;
  /** The failing run recorded for each criterion before the build. */
  red: Record<string, { suite: string; command: string; result: string; at: string }>;
  /** A recorded reason for each change to a test file of `tests`, with the content hash it explains. */
  edits: { file: string; hash: string; reason: string; by: string; at: string }[];
  /** The latest per-criterion verdicts of each reviewer role, and the round and file hash they were read from. */
  reviews: Record<string, { round: number; hash: string; verdicts: Record<string, AcVerdict> }>;
  /** Closed review rounds. */
  rounds: { round: number; result: 'PASS' | 'FAIL'; fails: { ac: string; by: string; reason: string }[]; at: string }[];
  /** A FAIL round sent the work back to the builders; cleared when a builder hands it on with every test green. */
  fixing: boolean;
  /** Failed rounds allowed before the runner stops and asks the human (3; each "deir run resume" adds 3 more). */
  limit: number;
  /** When the first handoff to the builders was recorded. */
  build_started_at?: string;
  /** Set when the limit of failed rounds is reached: no handoff goes on until the human resumes the run. */
  stopped?: { at: string; reason: string };
}

/** .deir/releases/<version>.yaml */
export interface Release {
  version: string;
  title: string;
  status: 'draft' | 'shipped';
  features: string[];
  marketing: 'none' | 'requested' | 'done';
  created_at: string;
  shipped_at?: string;
}

export const APPROVAL_KINDS = ['G1', 'G2', 'GD', 'skill', 'budget', 'stack', 'release', 'marketing', 'other'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/** Where a human decision came from. Agents have no source of their own. */
export const DECISION_SOURCES = ['chat', 'dashboard', 'cli', 'server'] as const;
export type DecisionSource = (typeof DECISION_SOURCES)[number];

export type Decision = 'approved' | 'rejected';

/** An approval folded from its JSONL records. */
export interface Approval {
  id: string;
  kind: ApprovalKind;
  title: string;
  feature?: string;
  ref?: string;
  data?: Record<string, unknown>;
  requested_by: string;
  requested_at: string;
  /** withdrawn: Deir closed it because the item started again (its kind changed); nobody decided it. */
  status: 'pending' | Decision | 'withdrawn';
  decided_at?: string;
  source?: DecisionSource;
  /** Id of the person who decided: a user id in server mode, "local" for the person at this machine. */
  decided_by?: string;
  note?: string;
}

/** One skill: a reference, where it comes from, the reviewed ref, and an optional local folder. */
export interface SkillRef {
  /** pack or pack:skill, e.g. "mattpocock-skills:code-review". */
  skill: string;
  source?: string;
  /** Git commit or tag that was reviewed; "to-pin" when no commit could be checked yet. */
  ref?: string;
  license?: string;
  /** Local folder or SKILL.md, relative to the repo root; hashed when present. */
  path?: string;
  /** Files and folders of the skill that are not installed, relative to its folder (license and credit files stay). */
  omit?: string[];
}

/**
 * What a capability is bound to: one skill, or several skills used together. In YAML either
 * `{ skill, source, ref }` or `{ skills: [ { skill, source, ref }, ... ] }`.
 */
export interface CapabilityBinding {
  skills: SkillRef[];
}

/** One capability as declared in capabilities.yaml (after merging template, org and project). */
export interface CapabilityDef {
  id: string;
  description: string;
  default?: CapabilityBinding;
  by_stack: Record<string, CapabilityBinding>;
  /** A project-level pin; wins over everything else. */
  pin?: CapabilityBinding;
  /** Each project switches it on or off (project.yaml optional_capabilities, "deir cap on|off"). */
  optional?: boolean;
  /** For an optional capability: on in a project that has not switched it either way. */
  on_by_default?: boolean;
}

export interface SkillScan {
  status: 'clean' | 'flagged' | 'not-scanned';
  findings: string[];
}

export type ReviewState = 'approved' | 'pending-review' | 'rejected';

/** The lock of one skill of a capability. */
export interface SkillLockEntry {
  skill: string;
  source?: string;
  /** The reviewed git ref ("to-pin" when not pinned yet). */
  ref?: string;
  path?: string;
  sha256: string;
  /** "content" when a local skill folder was hashed, "descriptor" when only the reference was. */
  hash_of: 'content' | 'descriptor';
  scan: SkillScan;
  review: ReviewState;
  approval_id?: string;
  locked_at: string;
}

/** One entry of .deir/capabilities.lock.json: every skill of the capability, locked one by one. */
export interface CapabilityLockEntry {
  /** Display label of the binding ("a + b"). */
  label: string;
  skills: SkillLockEntry[];
  /** approved when every skill is approved, otherwise pending-review. */
  review: ReviewState;
  locked_at: string;
}

export interface CapabilityLock {
  version: 1;
  capabilities: Record<string, CapabilityLockEntry>;
}

/** One step of a pipeline lane. */
export interface PipelineStep {
  id: string;
  /** Agent role, "builders" (the stack's builders), or "human". Absent for checks. */
  role?: string;
  /** A check run by deir instead of an agent, e.g. "dod". */
  check?: string;
  reads: string[];
  writes: string[];
  gate?: string;
  /** True when the gate applies to large items only (G2 in the fix lane). */
  gate_optional?: boolean;
  /**
   * "reach": once the design names its kind of work, that decides whether the gate applies (GD; design-files.ts).
   * "reproduced": the gate applies, whatever the size, when plan.md says the bug was not reproduced (G2; reproduce.ts).
   */
  gate_by?: 'reach' | 'reproduced';
  when?: string;
  /** The step this one starts after, when that is not the step above it: it runs beside the steps between them. */
  after?: string;
  /** Guidance for the agent of this step, shown in the orchestration skill. */
  note?: string;
}

/** What the Definition of Done asks of a lane (data/dod.yaml is the default). */
export interface LaneDod {
  reviews?: string[];
  /** stack: a test row per layer of the stack; affected: only the item's affected layers; none. */
  tests?: 'stack' | 'affected' | 'none';
  docs?: boolean;
  /**
   * Acceptance criteria (AC-1, AC-2, ... in spec.md, or plan.md for a lane without a spec). auto: each one in the
   * file needs a passing test row tagged with it; required: the same, and the file must have at least one;
   * none: not checked. Default auto (none when the lane asks for no tests).
   */
  acceptance?: 'auto' | 'required' | 'none';
}

export interface Lane {
  name: string;
  description: string;
  steps: PipelineStep[];
  dod?: LaneDod;
}

export interface GateLine {
  ok: boolean;
  text: string;
}

export interface GateResult {
  ok: boolean;
  feature: string;
  lines: GateLine[];
  /** Short descriptions of what is still missing. */
  missing: string[];
}

/** One line of .deir/events.jsonl. */
export interface DeirEvent {
  at: string;
  type: string;
  actor?: string;
  feature?: string;
  /** The Claude Code session that caused it (hook events), for filtering by session. */
  session?: string;
  data?: Record<string, unknown>;
}
