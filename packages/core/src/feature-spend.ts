// What each feature cost: which feature a session's spend belongs to, and a project's spend summed by feature.
import { projectLedger, type LedgerEntry } from './budget.js';
import { hasFeature, loadFeature } from './features.js';
import { doneTimes, featureState, shippedFeatures } from './m2-dashboard.js';
import { activeFeature } from './project.js';
import { listReleases, loadRelease } from './releases.js';
import { listSessions, loadSession, worktreeFor } from './sessions.js';

/**
 * The feature a session works on now: the one its worktree or its session is for, else the project's active
 * feature while that is not done. Undefined when there is none: that spend is not linked to a feature.
 */
export function workingFeature(root: string, cwd: string, sessionId?: string): string | undefined {
  const own = worktreeFor(root, cwd)?.feature ?? (sessionId ? loadSession(root, sessionId)?.feature : undefined);
  if (own) return hasFeature(root, own) ? own : undefined;
  const active = activeFeature(root);
  if (!active || !hasFeature(root, active)) return undefined;
  const releases = listReleases(root).map((v) => loadRelease(root, v));
  const merged = doneTimes(releases, listSessions(root)).has(active);
  return featureState(loadFeature(root, active), shippedFeatures(releases).has(active), merged) === 'done' ? undefined : active;
}

/** The spend of one feature, since it was opened. */
export interface FeatureSpend {
  usd: number;
  input_tokens: number;
  output_tokens: number;
  /** The most expensive agent first. */
  agents: { agent: string; usd: number }[];
  /** Oldest first; days without spend are left out. */
  days: { day: string; usd: number }[];
}

/** A project's spend by feature, and what is not linked to one (from before features were recorded, or outside one). */
export interface ProjectFeatureSpend {
  features: Map<string, FeatureSpend>;
  unlinked_usd: number;
}

/** Sums a project's ledger by feature. `only` picks the entries that count (default: all). */
export function spendByFeature(home: string, company: string, project: string, only: (e: LedgerEntry) => boolean = () => true): ProjectFeatureSpend {
  const sums = new Map<string, { usd: number; input: number; output: number; agents: Map<string, number>; days: Map<string, number> }>();
  let unlinked = 0;
  for (const e of projectLedger(home, company, project)) {
    if (!only(e)) continue;
    if (!e.feature) {
      unlinked += e.usd;
      continue;
    }
    const s = sums.get(e.feature) ?? { usd: 0, input: 0, output: 0, agents: new Map(), days: new Map() };
    s.usd += e.usd;
    s.input += e.input_tokens;
    s.output += e.output_tokens;
    s.agents.set(e.agent, (s.agents.get(e.agent) ?? 0) + e.usd);
    s.days.set(e.day, (s.days.get(e.day) ?? 0) + e.usd);
    sums.set(e.feature, s);
  }
  const features = new Map<string, FeatureSpend>();
  for (const [slug, s] of sums) {
    features.set(slug, {
      usd: s.usd,
      input_tokens: s.input,
      output_tokens: s.output,
      agents: [...s.agents].map(([agent, usd]) => ({ agent, usd })).sort((a, b) => b.usd - a.usd),
      days: [...s.days].map(([day, usd]) => ({ day, usd })).sort((a, b) => a.day.localeCompare(b.day)),
    });
  }
  return { features, unlinked_usd: unlinked };
}
