// Per-project guard settings: which branches are protected and which of the configurable rules apply.
// Deir's own safety rules (secrets, approvals, hook settings, skill installs, accounts) are not here:
// they always apply. A project sets the rest in the `guard:` block of .deir/project.yaml.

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

/** The `guard:` block of .deir/project.yaml, as written. */
export interface GuardConfig {
  /** Branches only a pull request may change. Absent: main and master. [] protects none. */
  protected_branches?: string[];
  /** Configurable rules to switch on (those off by default: stash, pr-merge). */
  block?: string[];
  /** Configurable rules to switch off (those on by default). */
  allow?: string[];
  /** The project's own refusals: a regular expression on the command line, and why. */
  extra?: { pattern: string; why: string }[];
}

/** What the guard applies to one project. */
export interface GuardPolicy {
  protectedBranches: readonly string[];
  rules: ReadonlySet<GuardRuleId>;
  extra: readonly { pattern: RegExp; why: string }[];
  /** True when the project's own `guard:` block set it; false for Deir's defaults. */
  fromProject: boolean;
}

const BRANCH_NAME = /^(?!-)[\w./-]+$/;

function isRuleId(id: string): id is GuardRuleId {
  return (GUARD_RULE_IDS as string[]).includes(id);
}

/**
 * The policy for a project's `guard:` block (Deir's defaults when it has none). Throws on an unknown
 * rule id, a bad branch name or a pattern that does not compile, so the hook fails closed.
 */
export function guardPolicy(cfg?: GuardConfig): GuardPolicy {
  if (!cfg) return DEFAULT_POLICY;
  const rules = new Set(GUARD_RULE_IDS.filter((id) => GUARD_RULES[id].on));
  for (const [list, on] of [[cfg.block, true], [cfg.allow, false]] as const) {
    for (const id of list ?? []) {
      if (!isRuleId(id)) throw new Error(`guard: unknown rule "${id}" (rules: ${GUARD_RULE_IDS.join(', ')})`);
      if (on) rules.add(id);
      else rules.delete(id);
    }
  }
  const both = (cfg.block ?? []).filter((id) => (cfg.allow ?? []).includes(id));
  if (both.length) throw new Error(`guard: ${both.join(', ')} is both blocked and allowed`);
  const protectedBranches = cfg.protected_branches ?? DEFAULT_PROTECTED_BRANCHES;
  for (const b of protectedBranches) if (!BRANCH_NAME.test(b)) throw new Error(`guard: "${b}" is not a branch name`);
  const extra = (cfg.extra ?? []).map((e) => {
    if (!e.why) throw new Error(`guard: the extra rule /${e.pattern}/ needs a "why"`);
    try {
      return { pattern: new RegExp(e.pattern, 'i'), why: e.why };
    } catch (x) {
      throw new Error(`guard: the extra rule /${e.pattern}/ is not a valid pattern (${x instanceof Error ? x.message : String(x)})`);
    }
  });
  return { protectedBranches, rules, extra, fromProject: true };
}

export const DEFAULT_POLICY: GuardPolicy = {
  protectedBranches: DEFAULT_PROTECTED_BRANCHES,
  rules: new Set(GUARD_RULE_IDS.filter((id) => GUARD_RULES[id].on)),
  extra: [],
  fromProject: false,
};

/** Where a policy comes from, for refusal messages. */
export function policySource(policy: GuardPolicy): string {
  return policy.fromProject ? 'set in .deir/project.yaml, guard:' : "Deir's default";
}

/** The protected-branch rule in words, e.g. "develop and main change only through a pull request". */
export function protectedRuleText(policy: GuardPolicy): string {
  const names = [...policy.protectedBranches];
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? 'no branch');
  return `${list} change only through a pull request; ${policySource(policy)}`;
}

/** A plain view of the policy, for `deir guard show` and the dashboard. */
export function describeGuard(cfg?: GuardConfig): {
  source: 'project' | 'default';
  protected_branches: string[];
  rules: { id: GuardRuleId; label: string; on: boolean; default_on: boolean }[];
  extra: { pattern: string; why: string }[];
  error?: string;
} {
  try {
    const p = guardPolicy(cfg);
    return {
      source: p.fromProject ? 'project' : 'default',
      protected_branches: [...p.protectedBranches],
      rules: GUARD_RULE_IDS.map((id) => ({ id, label: GUARD_RULES[id].label, on: p.rules.has(id), default_on: GUARD_RULES[id].on })),
      extra: cfg?.extra ?? [],
    };
  } catch (e) {
    return {
      source: 'project',
      protected_branches: [],
      rules: GUARD_RULE_IDS.map((id) => ({ id, label: GUARD_RULES[id].label, on: true, default_on: GUARD_RULES[id].on })),
      extra: cfg?.extra ?? [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
