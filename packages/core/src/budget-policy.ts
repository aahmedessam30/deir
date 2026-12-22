// Budget policies: parse, check and describe `{ mode: unlimited }` or
// `{ mode: limited, monthly_usd, daily_usd?, per_agent? }`. Pure functions with no file access, so
// company, project and workspace loaders can all use them.
import { asNumber, asRecord, isRecord } from './util/coerce.js';
import { BUDGET_MODES, type AgentCaps, type BudgetMode, type BudgetPolicy } from './types.js';

/** The default budget: unlimited. Nothing is ever blocked; spend is still recorded. */
export const UNLIMITED: BudgetPolicy = Object.freeze({ mode: 'unlimited' }) as BudgetPolicy;

/** Keys of the old daily-limit format (v0 before budgets were optional). They are no longer read. */
export const LEGACY_BUDGET_KEYS = ['per_agent_daily_usd', 'per_project_daily_usd', 'per_agent_daily_tokens', 'per_project_daily_tokens'] as const;

function positive(v: unknown): number | undefined {
  const n = asNumber(v, NaN);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseCaps(v: unknown): AgentCaps | undefined {
  if (!isRecord(v)) return undefined;
  const caps: AgentCaps = {};
  const d = positive(v.daily_usd);
  const m = positive(v.monthly_usd);
  if (d !== undefined) caps.daily_usd = d;
  if (m !== undefined) caps.monthly_usd = m;
  return Object.keys(caps).length ? caps : undefined;
}

/** Problems with a budget value as written in YAML or sent to the office (empty when it is fine). */
export function budgetProblems(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!isRecord(v)) return ['budget must be a map: { mode: unlimited } or { mode: limited, monthly_usd: <n> }'];
  const problems: string[] = [];
  const mode = v.mode;
  if (mode === undefined) {
    if (LEGACY_BUDGET_KEYS.some((k) => k in v)) return [];
    problems.push('budget.mode must be unlimited or limited');
  } else if (!(BUDGET_MODES as readonly unknown[]).includes(mode)) problems.push('budget.mode must be unlimited or limited');
  if (mode === 'limited' && positive(v.monthly_usd) === undefined) problems.push('a limited budget needs monthly_usd (a number above 0)');
  if (v.daily_usd !== undefined && positive(v.daily_usd) === undefined) problems.push('budget.daily_usd must be a number above 0');
  if (v.monthly_usd !== undefined && positive(v.monthly_usd) === undefined) problems.push('budget.monthly_usd must be a number above 0');
  if (v.per_agent !== undefined) {
    const pa = asRecord(v.per_agent);
    if (!isRecord(v.per_agent)) problems.push('budget.per_agent must be a map with daily_usd and/or monthly_usd');
    for (const k of ['daily_usd', 'monthly_usd']) {
      if (pa[k] !== undefined && positive(pa[k]) === undefined) problems.push(`budget.per_agent.${k} must be a number above 0`);
    }
  }
  return problems;
}

/**
 * Read a budget. Missing or empty means unlimited. The old per_*_daily_* keys without a mode are
 * reported as `legacy` and read as unlimited (they were template defaults, not choices).
 */
export function parseBudgetPolicy(v: unknown): { policy: BudgetPolicy; legacy: boolean } {
  const r = asRecord(v);
  const legacy = r.mode === undefined && LEGACY_BUDGET_KEYS.some((k) => k in r);
  const mode: BudgetMode = r.mode === 'limited' ? 'limited' : 'unlimited';
  const policy: BudgetPolicy = { mode };
  if (mode === 'limited') {
    const monthly = positive(r.monthly_usd);
    // A limited budget with no valid monthly cap cannot be enforced: read it as unlimited
    // (budgetProblems reports it, and imports refuse it).
    if (monthly === undefined) policy.mode = 'unlimited';
    else policy.monthly_usd = monthly;
    const daily = positive(r.daily_usd);
    if (daily !== undefined && policy.mode === 'limited') policy.daily_usd = daily;
  }
  const caps = parseCaps(r.per_agent);
  if (caps) policy.per_agent = caps;
  return { policy, legacy };
}

/** The YAML form of a policy (only the keys that are set). */
export function budgetToYaml(p: BudgetPolicy): Record<string, unknown> {
  const out: Record<string, unknown> = { mode: p.mode };
  if (p.mode === 'limited') {
    out.monthly_usd = p.monthly_usd;
    if (p.daily_usd !== undefined) out.daily_usd = p.daily_usd;
  }
  if (p.per_agent && Object.keys(p.per_agent).length) out.per_agent = { ...p.per_agent };
  return out;
}

/** One line such as "unlimited" or "limited: $50/month, $5/day; per agent $2/day". */
export function describeBudget(p: BudgetPolicy): string {
  const parts: string[] = [];
  if (p.mode === 'limited') {
    parts.push(`limited: $${p.monthly_usd}/month${p.daily_usd !== undefined ? `, $${p.daily_usd}/day` : ''}`);
  } else parts.push('unlimited');
  const a = p.per_agent;
  if (a && (a.daily_usd !== undefined || a.monthly_usd !== undefined)) {
    const caps = [a.monthly_usd !== undefined ? `$${a.monthly_usd}/month` : '', a.daily_usd !== undefined ? `$${a.daily_usd}/day` : ''].filter(Boolean);
    parts.push(`per agent ${caps.join(', ')}`);
  }
  return parts.join('; ');
}
