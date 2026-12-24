// Helpers for the dashboard's M2 screens (home, organization, project, budget, skills, settings, add
// organization). Read-only views over the same files the CLI and hooks use, plus creating an
// organization from the dashboard. Nothing here decides anything: approvals still go through decide().
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { deirHome, homePaths, templatesDir } from './paths.js';
import { readText, readYaml, today, writeText } from './util/fs.js';
import { asArray, asBool, asRecord, asString } from './util/coerce.js';
import { companyExists, createCompany, listTemplates, setCompanyBudget, templateDir } from './company.js';
import { budgetProblems, parseBudgetPolicy } from './budget-policy.js';
import { readLedger, thisMonth, type LedgerEntry } from './budget.js';
import { eventStore } from './events.js';
import type { BudgetPolicy, DeirEvent, FeatureStatus, Release } from './types.js';

/** One template's staff, for the "Add organization" preview. */
export interface TemplateSummary {
  id: string;
  label: string;
  agents: number;
  enabledAgents: number;
  departments: { id: string; name: string; agents: { role: string; name: string; enabled: boolean; perRelease: boolean }[] }[];
}

function templateLabel(id: string): string {
  const s = id.replace(/[-_]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Every template that ships with Deir, with its departments and agents. */
export function templateSummaries(): TemplateSummary[] {
  if (!fs.existsSync(templatesDir())) return [];
  return listTemplates().map((id) => {
    const doc = asRecord(readYaml(path.join(templateDir(id), 'departments.yaml'), {}));
    const departments = asArray(doc.departments).map((d) => {
      const dep = asRecord(d);
      return {
        id: asString(dep.id),
        name: asString(dep.name, asString(dep.id)),
        agents: asArray(dep.agents).map((a) => {
          const r = asRecord(a);
          return { role: asString(r.role), name: asString(r.name, asString(r.role)), enabled: asBool(r.enabled, true), perRelease: asBool(r.per_release, false) };
        }),
      };
    });
    const all = departments.flatMap((d) => d.agents);
    return { id, label: templateLabel(id), agents: all.length, enabledAgents: all.filter((a) => a.enabled).length, departments };
  });
}

/** What the dashboard sends to create an organization. */
export interface NewOrganization {
  id: string;
  name: string;
  template?: string;
  /** GitHub/GitLab user or organization that owns its repos (informational, never called). */
  git_owner?: string;
  git_owner_kind?: 'user' | 'org';
  /** Left out: unlimited (the default). */
  budget?: BudgetPolicy;
}

const ORG_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const GIT_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;

/** Problems with a new organization request (empty when it can be created). */
export function newOrganizationProblems(v: unknown, home: string = deirHome()): string[] {
  const r = asRecord(v);
  const problems: string[] = [];
  const id = asString(r.id).trim();
  const name = asString(r.name).trim();
  if (!ORG_ID_RE.test(id)) problems.push('id (the slug) must be lowercase letters, digits and dashes, starting with a letter or digit');
  else if (companyExists(id, home)) problems.push(`an organization "${id}" already exists`);
  if (!name) problems.push('name is required');
  else if (name.length > 80) problems.push('name must be 80 characters or fewer');
  const template = asString(r.template);
  if (template && !listTemplates().includes(template)) problems.push(`template must be one of ${listTemplates().join(', ')}`);
  const owner = asString(r.git_owner).trim();
  if (owner && !GIT_OWNER_RE.test(owner)) problems.push('git_owner must be a user or organization name (letters, digits, dots, dashes, underscores)');
  const kind = asString(r.git_owner_kind);
  if (kind && kind !== 'user' && kind !== 'org') problems.push('git_owner_kind must be user or org');
  if (r.budget !== undefined && r.budget !== null) problems.push(...budgetProblems(r.budget));
  return problems;
}

/**
 * Create an organization from the dashboard: company.yaml from the template (unlimited budget unless a
 * limit is given), an empty roster.yaml, and the git owner when given. Throws when it cannot.
 */
export function createOrganization(v: unknown, home: string = deirHome()): NewOrganization {
  const problems = newOrganizationProblems(v, home);
  if (problems.length) throw new Error(problems.join('; '));
  const r = asRecord(v);
  const org: NewOrganization = { id: asString(r.id).trim(), name: asString(r.name).trim() };
  const template = asString(r.template);
  if (template) org.template = template;
  const owner = asString(r.git_owner).trim();
  if (owner) {
    org.git_owner = owner;
    org.git_owner_kind = asString(r.git_owner_kind) === 'org' ? 'org' : 'user';
  }
  createCompany(org.id, { name: org.name, ...(org.template ? { template: org.template } : {}) }, home);
  const file = path.join(homePaths(home).company(org.id), 'company.yaml');
  if (org.git_owner) {
    const doc = YAML.parseDocument(readText(file));
    doc.set('git_owner', org.git_owner);
    doc.set('git_owner_kind', org.git_owner_kind);
    writeText(file, doc.toString({ lineWidth: 0 }));
  }
  if (r.budget !== undefined && r.budget !== null) {
    const policy = parseBudgetPolicy(r.budget).policy;
    setCompanyBudget(org.id, policy, home);
    if (policy.mode === 'limited') org.budget = policy;
  }
  return org;
}

/** The git owner of an organization from its company.yaml, when set. */
export function gitOwnerOf(org: string, home: string = deirHome()): { owner: string; kind: 'user' | 'org' } | null {
  const cfg = asRecord(readYaml(path.join(homePaths(home).company(org), 'company.yaml'), {}));
  const owner = asString(cfg.git_owner);
  if (!owner) return null;
  return { owner, kind: asString(cfg.git_owner_kind) === 'org' ? 'org' : 'user' };
}

/** Spend today and this month, summed from the ledger, for an organization ("" = standalone) and optionally one project. */
export interface SpendTotals {
  today_usd: number;
  month_usd: number;
}

/** Spend totals keyed by "company", "company/project" and "company/project/agent" for today and this month. Entries that `skip` names count for the organization only. */
export function spendIndex(home: string = deirHome(), day = today(), skip?: (e: LedgerEntry) => boolean): Map<string, SpendTotals> {
  const month = thisMonth(day);
  const out = new Map<string, SpendTotals>();
  const add = (key: string, usd: number, isToday: boolean) => {
    const t = out.get(key) ?? { today_usd: 0, month_usd: 0 };
    t.month_usd += usd;
    if (isToday) t.today_usd += usd;
    out.set(key, t);
  };
  for (const e of readLedger(home)) {
    if (!e.day.startsWith(month)) continue;
    const isToday = e.day === day;
    add(e.company, e.usd, isToday);
    if (skip?.(e)) continue;
    add(`${e.company}/${e.project}`, e.usd, isToday);
    add(`${e.company}/${e.project}/${e.agent}`, e.usd, isToday);
  }
  return out;
}

/** Round to cents for display. */
export function cents(usd: number): number {
  return Math.round(usd * 100) / 100;
}

/** Where a feature stands, for counting: done, blocked, waiting on a gate, someone working, or idle. */
export type FeatureState = 'done' | 'blocked' | 'waiting' | 'working' | 'idle';

/**
 * The state of a feature from its status, whether a shipped release holds it, and whether its PR was merged
 * (the sessions board ends a feature's sessions with the reason "merged" when it sees the merge).
 */
export function featureState(f: FeatureStatus, shipped: boolean, merged = false): FeatureState {
  if (shipped || merged || f.stage === 'done' || f.stage === 'merged') return 'done';
  const agents = Object.values(f.agents);
  if (agents.some((a) => a.status === 'blocked' || a.status === 'failed')) return 'blocked';
  if (Object.values(f.gates).some((g) => g === 'pending') || f.stage === 'merge') return 'waiting';
  if (agents.some((a) => a.status === 'working' || a.status === 'ready')) return 'working';
  return 'idle';
}

/** Slugs of the features in shipped releases. */
export function shippedFeatures(releases: Release[]): Set<string> {
  return new Set(releases.filter((r) => r.status === 'shipped').flatMap((r) => r.features));
}

/** When each feature was done (its first shipped release, or its first merged PR), by slug. */
export function doneTimes(releases: Release[], sessions: { feature?: string; ended_at?: string; ended_reason?: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const keep = (slug: string, at: string) => {
    const prev = out.get(slug);
    if (!prev || at < prev) out.set(slug, at);
  };
  for (const r of releases) if (r.status === 'shipped') for (const slug of r.features) keep(slug, r.shipped_at ?? r.created_at);
  for (const s of sessions) if (s.feature && s.ended_reason === 'merged' && s.ended_at) keep(s.feature, s.ended_at);
  return out;
}

/** The last `limit` events of a project (newest first), optionally of one feature. */
export function recentEvents(root: string, limit: number, feature?: string): DeirEvent[] {
  const all = eventStore(root).list(feature ? { feature } : {});
  return all.slice(Math.max(0, all.length - limit)).reverse();
}

/** Days in the month of `day` (YYYY-MM-DD). */
export function daysInMonth(day = today()): number {
  const [y, m] = day.split('-').map(Number);
  return new Date(y ?? 2000, m ?? 1, 0).getDate();
}

/**
 * When a monthly limit would be reached at the current pace: the day of the month (1..31), or null when
 * the pace stays under the limit this month (or there is no spend or no limit).
 */
export function forecastStopDay(monthSpendUsd: number, monthlyLimitUsd: number | null, day = today()): number | null {
  if (monthlyLimitUsd === null || monthSpendUsd <= 0) return null;
  const elapsed = Number(day.slice(8, 10)) || 1;
  const perDay = monthSpendUsd / elapsed;
  if (monthSpendUsd >= monthlyLimitUsd) return elapsed;
  const stop = Math.ceil(monthlyLimitUsd / perDay);
  return stop <= daysInMonth(day) ? stop : null;
}
