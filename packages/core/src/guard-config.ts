// Per-project guard settings: which branches are protected and which of the configurable rules apply.
// Deir's own safety rules (secrets, approvals, hook settings, skill installs, accounts) are not here:
// they always apply. The team sets the rest in the `guard:` block of .deir/project.yaml, committed with the
// project. A `guard:` block in .deir/local.yaml (this computer, never in git) can only make them stricter.

import { isRecord } from './util/coerce.js';

/** The rules a project can switch on or off. */
export const GUARD_RULES = {
  'force-push': { on: true, label: 'force push (rewrites remote history)' },
  'reset-hard': { on: true, label: 'git reset --hard (discards work)' },
  discard: { on: true, label: 'discarding changes (git checkout -- / ., git restore, git switch --discard-changes, git clean -f)' },
  deploy: { on: true, label: 'deploy or production change' },
  stash: { on: false, label: 'git stash (can lose work)' },
  'pr-merge': { on: false, label: 'merging a pull request (gh pr merge, glab mr merge)' },
} as const;

export type GuardRuleId = keyof typeof GUARD_RULES;
export const GUARD_RULE_IDS = Object.keys(GUARD_RULES) as GuardRuleId[];

/** Branches a merge, commit or push may not write unless the project says otherwise. */
export const DEFAULT_PROTECTED_BRANCHES: readonly string[] = ['main', 'master'];

/** A `guard:` block as written, in .deir/project.yaml (the team) or .deir/local.yaml (this computer). */
export interface GuardConfig {
  /** Branches only a pull request may change. The team's: absent is main and master, [] none. This computer's: added to those. */
  protected_branches?: string[];
  /** Configurable rules to switch on (those off by default: stash, pr-merge). */
  block?: string[];
  /** Configurable rules to switch off (those on by default). Has no effect in this computer's block. */
  allow?: string[];
  /** The project's own refusals: a regular expression on the command line, and why. */
  extra?: { pattern: string; why: string }[];
}

/** Where a rule comes from: Deir's default, the team's .deir/project.yaml, or this computer's .deir/local.yaml. */
export type GuardSource = 'default' | 'project' | 'local';

/** What the guard applies to one project. */
export interface GuardPolicy {
  protectedBranches: readonly string[];
  rules: ReadonlySet<GuardRuleId>;
  extra: readonly { pattern: RegExp; why: string; source: GuardSource }[];
  /** Who set each protected branch and each rule (on or off). */
  sources: { branches: ReadonlyMap<string, GuardSource>; rules: ReadonlyMap<GuardRuleId, GuardSource> };
}

const BRANCH_NAME = /^(?!-)[\w./-]+$/;
const TEAM_FILE = '.deir/project.yaml';
const LOCAL_FILE = '.deir/local.yaml';

function isRuleId(id: string): id is GuardRuleId {
  return (GUARD_RULE_IDS as string[]).includes(id);
}

/** Throws on a mistake in one block, naming its file; returns its extra rules, compiled. */
function checkBlock(cfg: GuardConfig, file: string, source: GuardSource): GuardPolicy['extra'] {
  const fail = (what: string): never => {
    throw new Error(`${file}, guard: ${what}`);
  };
  for (const id of [...(cfg.block ?? []), ...(cfg.allow ?? [])]) if (!isRuleId(id)) fail(`unknown rule "${id}" (rules: ${GUARD_RULE_IDS.join(', ')})`);
  const both = (cfg.block ?? []).filter((id) => (cfg.allow ?? []).includes(id));
  if (both.length) fail(`${both.join(', ')} is both blocked and allowed`);
  for (const b of cfg.protected_branches ?? []) if (!BRANCH_NAME.test(b)) fail(`"${b}" is not a branch name`);
  return (cfg.extra ?? []).map((e) => {
    if (!e.why) fail(`the extra rule /${e.pattern}/ needs a "why"`);
    try {
      return { pattern: new RegExp(e.pattern, 'i'), why: e.why, source };
    } catch (x) {
      return fail(`the extra rule /${e.pattern}/ is not a valid pattern (${x instanceof Error ? x.message : String(x)})`);
    }
  });
}

/**
 * The policy of a project: Deir's defaults, then the team's `guard:` block, then this computer's. The team's
 * block may loosen the defaults; this computer's only adds (branches, rules, refusals), so it can never undo
 * what the team or Deir set. Throws on an unknown rule id, a bad branch name or a pattern that does not
 * compile, so the hook fails closed.
 */
export function guardPolicy(cfg: GuardConfig = {}, local: GuardConfig = {}): GuardPolicy {
  const extra = [...checkBlock(cfg, TEAM_FILE, 'project'), ...checkBlock(local, LOCAL_FILE, 'local')];
  const ruleSources = new Map<GuardRuleId, GuardSource>(GUARD_RULE_IDS.map((id) => [id, 'default']));
  const rules = new Set(GUARD_RULE_IDS.filter((id) => GUARD_RULES[id].on));
  for (const id of (cfg.block ?? []) as GuardRuleId[]) {
    rules.add(id);
    ruleSources.set(id, 'project');
  }
  for (const id of (cfg.allow ?? []) as GuardRuleId[]) {
    rules.delete(id);
    ruleSources.set(id, 'project');
  }
  for (const id of (local.block ?? []) as GuardRuleId[]) {
    if (rules.has(id)) continue;
    rules.add(id);
    ruleSources.set(id, 'local');
  }
  const branches = new Map<string, GuardSource>();
  for (const b of cfg.protected_branches ?? DEFAULT_PROTECTED_BRANCHES) branches.set(b, cfg.protected_branches ? 'project' : 'default');
  for (const b of local.protected_branches ?? []) if (!branches.has(b)) branches.set(b, 'local');
  return { protectedBranches: [...branches.keys()], rules, extra, sources: { branches, rules: ruleSources } };
}

export const DEFAULT_POLICY: GuardPolicy = guardPolicy();

/**
 * This computer's `guard:` block, read strictly: a value of the wrong shape or an unknown key throws instead
 * of being skipped, so a rule that was written is never dropped in silence.
 */
export function parseLocalGuard(v: unknown): GuardConfig | undefined {
  if (v === undefined || v === null) return undefined;
  const fail = (what: string): never => {
    throw new Error(`${LOCAL_FILE}, guard: ${what}`);
  };
  if (!isRecord(v)) return fail('must be a block with protected_branches, block or extra');
  const known = ['protected_branches', 'block', 'allow', 'extra'];
  for (const k of Object.keys(v)) if (!known.includes(k)) fail(`unknown key "${k}" (keys: ${known.join(', ')})`);
  const g: GuardConfig = {};
  for (const k of ['protected_branches', 'block', 'allow'] as const) {
    const list = v[k];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list) || list.some((x) => typeof x !== 'string' || !x)) fail(`${k} must be a list of names`);
    g[k] = list as string[];
  }
  if (v.extra !== undefined && v.extra !== null) {
    if (!Array.isArray(v.extra) || v.extra.some((e) => !isRecord(e) || typeof e.pattern !== 'string' || !e.pattern || typeof e.why !== 'string')) {
      fail('extra must be a list of { pattern, why }');
    }
    g.extra = (v.extra as { pattern: string; why: string }[]).map((e) => ({ pattern: e.pattern, why: e.why }));
  }
  return g;
}

/** A source in words, for refusal messages. */
export function sourceText(source: GuardSource): string {
  if (source === 'project') return `set in ${TEAM_FILE}, guard:`;
  if (source === 'local') return `set on this computer in ${LOCAL_FILE}, guard:`;
  return "Deir's default";
}

/**
 * The protected-branch rule in words, e.g. "develop and main change only through a pull request; Deir's default".
 * With the branch that was hit, the source is that branch's; without one, every source is named.
 */
export function protectedRuleText(policy: GuardPolicy, branch?: string): string {
  const names = [...policy.protectedBranches];
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? 'no branch');
  const all = [...new Set(policy.sources.branches.values())];
  const hit = branch === undefined ? undefined : policy.sources.branches.get(branch);
  const source = hit ? `${all.length > 1 ? `${branch} is ` : ''}${sourceText(hit)}` : all.map(sourceText).join('; ');
  return `${list} change only through a pull request; ${source}`;
}

/** A plain view of the policy, for `deir guard show` and the dashboard. */
export interface GuardDescription {
  /** Whether the team's block exists. Each branch, rule and refusal names its own source. */
  source: 'project' | 'default';
  protected_branches: string[];
  branch_sources: Record<string, GuardSource>;
  rules: { id: GuardRuleId; label: string; on: boolean; default_on: boolean; source: GuardSource }[];
  extra: { pattern: string; why: string; source: GuardSource }[];
  /** Rules this computer's block tries to allow while they are on: that has no effect. */
  ignored: string[];
  error?: string;
}

/** Describe the policy of these two blocks; `local` may throw (a mistake in its file), which becomes `error`. */
export function describeGuard(cfg?: GuardConfig, local: () => GuardConfig | undefined = () => undefined): GuardDescription {
  const source = cfg ? 'project' : 'default';
  try {
    const mine = local();
    const p = guardPolicy(cfg, mine);
    return {
      source,
      protected_branches: [...p.protectedBranches],
      branch_sources: Object.fromEntries(p.sources.branches),
      rules: GUARD_RULE_IDS.map((id) => ({ id, label: GUARD_RULES[id].label, on: p.rules.has(id), default_on: GUARD_RULES[id].on, source: p.sources.rules.get(id) ?? 'default' })),
      extra: [...(cfg?.extra ?? []).map((x) => ({ ...x, source: 'project' as const })), ...(mine?.extra ?? []).map((x) => ({ ...x, source: 'local' as const }))],
      ignored: (mine?.allow ?? []).filter((id) => (p.rules as ReadonlySet<string>).has(id)),
    };
  } catch (e) {
    return {
      source,
      protected_branches: [],
      branch_sources: {},
      rules: GUARD_RULE_IDS.map((id) => ({ id, label: GUARD_RULES[id].label, on: true, default_on: GUARD_RULES[id].on, source: 'default' })),
      extra: (cfg?.extra ?? []).map((x) => ({ ...x, source: 'project' })),
      ignored: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
