// The views the dashboard's screens share (home, organization, project, activity, budget): one project's
// summary with its loaded context, an organization's summary, and an event with names. Every function only
// lists what the person may read.
import fs from 'node:fs';
import {
  coreStack,
  stackCard,
  allAgents, allScopes, can, canProject, cents, checkBudget, describeBudget, doneTimes, featureState, findAgent, forecastStopDay, gitOwnerOf, listApprovals,
  listCompanies, listFeatures, listProjects, listReleases, loadCompany, loadContext, listSessions, loadFeature, loadRelease, projectPaths, recentEvents, remoteWebUrl, roleIn,
  roleInProject, shippedFeatures, spendByFeature, spendIndex, workSpansOf, UNLIMITED, loadScope, type Company, type DeirEvent, type Principal, type ProjectContext, type ProjectEntry, type ProjectFeatureSpend,
} from '@deir/core';

import { hasSyncedData, recentSyncedEvents, syncedApprovals, syncedFeatures, syncedReleases, syncedEvents, syncedSessions, syncedSource, syncKey, type SyncedSource } from './synced.js';

export type SpendMap = Map<string, { today_usd: number; month_usd: number }>;

/** Organization ids as Deir writes them (they name a folder), and project ids (registry keys). */
export const SAFE_ID = /^[a-z0-9][a-z0-9-]*$/i;
export const SAFE_PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The context of a registered project when it is cloned and initialized on this machine, else null. */
export function contextOf(home: string, entry: ProjectEntry): ProjectContext | null {
  if (!entry.cloned || !entry.local_path || !fs.existsSync(projectPaths(entry.local_path).config)) return null;
  try {
    const ctx = loadContext(entry.local_path, home);
    return ctx.project.id === entry.id ? ctx : null;
  } catch {
    return null;
  }
}

/** On a server, a project shown from what linked laptops sent: they sent something, or there is no clone here. */
export function isSynced(home: string, org: string | null, entry: ProjectEntry, server: boolean): boolean {
  return server && (hasSyncedData(home, syncKey(org, entry.id)) || !contextOf(home, entry));
}

/** The registered project's folder is on this machine. */
export function hasCopy(entry: ProjectEntry): boolean {
  return !!(entry.cloned && entry.local_path);
}

/** Spend totals (spendIndex). On a server, a synced project's are what its laptops sent; the organization's count all spend. */
export function spendOf(home: string, server: boolean): SpendMap {
  if (!server) return spendIndex(home);
  const synced = new Map<string, boolean>();
  return spendIndex(home, undefined, (e) => {
    if (e.device_id) return false;
    const key = syncKey(e.company || null, e.project);
    if (!synced.has(key)) synced.set(key, hasSyncedData(home, key));
    return synced.get(key)!;
  });
}

/** A project's spend by feature. Of a synced project on a server, what its laptops sent. */
export function featureSpendOf(home: string, org: string | null, project: string, synced: boolean): ProjectFeatureSpend {
  return spendByFeature(home, org ?? '', project, synced ? (e) => !!e.device_id : undefined);
}

function agentName(company: Company | null, role: string): string {
  return (company && findAgent(company, role)?.name) || role;
}

/** How many of a project's latest events are read to tell which sub-agents run now. */
const LIVE_EVENTS = 500;

/** Start of this week (Monday, local time) as an ISO string. */
export function weekStart(now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toISOString();
}

/**
 * One project as the M2 screens show it, plus its loaded context (not sent). On a server (`server` true), a
 * synced project (see isSynced) shows the features, sessions, events, releases and approvals the linked laptops
 * sent, never those of a clone the server has too; `synced` says who sent them, when, and whether there is one.
 */
export function projectSummary(home: string, user: Principal, org: string | null, entry: ProjectEntry, spend: SpendMap, server = false) {
  const key = syncKey(org, entry.id);
  const synced: SyncedSource | null = isSynced(home, org, entry, server) ? syncedSource(home, key, hasCopy(entry)) : null;
  const ctx = synced ? null : contextOf(home, entry);
  const root = ctx?.project.root;
  const events = synced ? syncedEvents(home, key) : null;
  // Agent names: the clone's roster, or for a synced project that of its organization (or the workspace).
  const company: Company | null = ctx?.company ?? (synced ? (org ? loadCompany(org, home) : loadScope(null, home, entry.name)) : null);
  const releases = root ? listReleases(root).map((v) => loadRelease(root, v)) : events ? syncedReleases(events) : [];
  const shipped = shippedFeatures(releases);
  const doneAt = root ? doneTimes(releases, listSessions(root)) : synced ? doneTimes(releases, syncedSessions(home, key)) : new Map<string, string>();
  const loaded = root ? listFeatures(root).map((slug) => loadFeature(root, slug)) : synced ? syncedFeatures(home, key) : [];
  const features = loaded.map((f) => {
    const state = featureState(f, shipped.has(f.slug), doneAt.has(f.slug));
    return { ...f, state, done_at: state === 'done' ? doneAt.get(f.slug) ?? f.updated_at : null };
  });
  const open = features.filter((f) => f.state !== 'done');
  const holding = open.flatMap((f) =>
    Object.entries(f.agents)
      // A handoff makes the receiver "ready": it holds the work from then on, so both count.
      .filter(([, a]) => a.status === 'working' || a.status === 'ready')
      .map(([role, a]) => ({ role, name: agentName(company, role), status: a.status, feature: f.slug, title: f.title, stage: f.stage, lane: f.lane, since: a.at, ...(a.note ? { note: a.note } : {}) })),
  );
  // Sub-agents running right now (their start and stop hooks, as the office floor shows them), on open work.
  const live = root ? recentEvents(root, LIVE_EVENTS).reverse() : events ? events.slice(-LIVE_EVENTS) : [];
  const running = workSpansOf(org, entry.id, live).filter((s) => s.state === 'running' && s.end === null && s.feature);
  const working = [...holding];
  for (const s of running) {
    const f = open.find((x) => x.slug === s.feature);
    if (!f) continue;
    const held = working.findIndex((w) => w.role === s.agent && w.feature === f.slug);
    if (held >= 0) working[held] = { ...working[held]!, status: 'working', since: s.start };
    else working.push({ role: s.agent, name: agentName(company, s.agent), status: 'working', feature: f.slug, title: f.title, stage: f.stage, lane: f.lane, since: s.start });
  }
  const blocked = open.flatMap((f) =>
    Object.entries(f.agents)
      .filter(([, a]) => a.status === 'blocked' || a.status === 'failed')
      .map(([role, a]) => ({ role, name: agentName(company, role), feature: f.slug, title: f.title, status: a.status, at: a.at, ...(a.note ? { note: a.note } : {}) })),
  );
  const pending = root ? listApprovals(root, { status: 'pending' }) : synced ? syncedApprovals(home, key, 'pending') : [];
  const registryBudget = entry.budget;
  const policy = registryBudget ?? ctx?.project.budget ?? UNLIMITED;
  const check = ctx ? checkBudget(home, ctx.company, ctx.project) : null;
  const s = spend.get(`${org ?? ''}/${entry.id}`) ?? { today_usd: 0, month_usd: 0 };
  const monthlyLimit = check ? check.project.monthlyLimitUsd : policy.mode === 'limited' ? policy.monthly_usd ?? null : null;
  const dailyLimit = check ? check.project.dailyLimitUsd : policy.mode === 'limited' ? policy.daily_usd ?? null : null;
  const draft = [...releases].reverse().find((r) => r.status === 'draft');
  const stack = ctx?.project.stack ?? entry.stack ?? null;
  const view = {
    id: entry.id,
    name: entry.name,
    org,
    org_name: org ? loadCompany(org, home).name : null,
    role: roleInProject(user, org, entry.id),
    status: ctx?.project.status ?? entry.status ?? 'active',
    registry_status: entry.status ?? null,
    cloned: !!entry.cloned,
    initialized: !!ctx,
    synced,
    url: remoteWebUrl(entry.url) ?? (entry.url && /^https?:\/\//.test(entry.url) ? entry.url : null),
    remote: entry.url ?? null,
    notes: entry.notes ?? null,
    stack,
    // The Stack card's: the core stack only (no UI kits, libraries, ORMs or practices).
    core_stack: stack ? coreStack(stack) : null,
    // The same, row by row with labels and versions, and the runtime (Node.js) first.
    stack_card: stack ? stackCard(coreStack(stack), root && fs.existsSync(root) ? root : null) : [],
    features: { total: features.length, in_flight: open.length, done: features.length - open.length, blocked: open.filter((f) => f.state === 'blocked').length, waiting: open.filter((f) => f.state === 'waiting').length },
    release: draft ? draft.version : null,
    working,
    blocked,
    pending_approvals: pending.length,
    budget: policy,
    budget_summary: describeBudget(policy),
    budget_source: registryBudget ? 'registry' : ctx?.project.budget ? 'project.yaml' : 'none',
    spent_today_usd: cents(s.today_usd),
    spent_month_usd: cents(s.month_usd),
    daily_limit_usd: dailyLimit,
    monthly_limit_usd: monthlyLimit,
    stop_day: forecastStopDay(s.month_usd, monthlyLimit),
    blocked_by_budget: check && !check.ok ? check.reason ?? 'over budget' : null,
    can_manage_budget: canProject(user, 'manage_budget', org, entry.id),
  };
  return { view, ctx, company, features, releases, pending, synced };
}

/** One project's summary (see projectSummary). */
export type ProjectSummary = ReturnType<typeof projectSummary>;

/** Every project the person can read, by scope, with its summary. */
export function readableProjectsOf(home: string, user: Principal, spend: SpendMap, only?: (org: string | null) => boolean, server = false): ProjectSummary[] {
return allScopes(home, listCompanies(home))
    .filter((org) => !only || only(org))
    .flatMap((org) => listProjects(org, home).filter((p) => canProject(user, 'read', org, p.id)).map((p) => projectSummary(home, user, org, p, spend, server)));
}

/** A project's latest events, newest first: of its clone, or the synced ones of a synced project. */
export function latestEvents(home: string, s: ProjectSummary, limit: number, feature?: string): DeirEvent[] {
  if (s.ctx) return recentEvents(s.ctx.project.root, limit, feature);
  return s.synced ? recentSyncedEvents(home, syncKey(s.view.org, s.view.id), limit, feature) : [];
}

/** An event as the activity lists show it: where it happened and who did it, by name. */
export function eventView(e: DeirEvent, s: ProjectSummary) {
return {
  ...e,
  company: s.view.org,
  org_name: s.view.org_name,
  project: s.view.id,
  actor_name: e.actor && !e.actor.startsWith('human') && e.actor !== 'deir' ? agentName(s.company, e.actor) : null,
  feature_title: e.feature ? s.features.find((f) => f.slug === e.feature)?.title ?? null : null,
};
}

/** One organization as the home and organization screens show it, with its projects' summaries. */
export function orgSummaryOf(home: string, user: Principal, id: string, rows: ProjectSummary[], spend: SpendMap) {
  const co = loadCompany(id, home);
  const mine = rows.filter((r) => r.view.org === id);
  const s = spend.get(id) ?? { today_usd: 0, month_usd: 0 };
  const limited = co.budget.mode === 'limited';
  return {
    id,
    name: co.name,
    template: co.template,
    git_owner: gitOwnerOf(id, home),
    role: roleIn(user, id),
    can_manage: can(user, 'manage_org', id),
    can_manage_budget: can(user, 'manage_budget', id),
    budget: co.budget,
    budget_summary: describeBudget(co.budget),
    spent_today_usd: cents(s.today_usd),
    spent_month_usd: cents(s.month_usd),
    monthly_limit_usd: limited ? co.budget.monthly_usd ?? null : null,
    daily_limit_usd: limited ? co.budget.daily_usd ?? null : null,
    stop_day: forecastStopDay(s.month_usd, limited ? co.budget.monthly_usd ?? null : null),
    pending_approvals: mine.reduce((n, r) => n + r.pending.length, 0),
    blocked: mine.reduce((n, r) => n + r.view.features.blocked, 0),
    agents: allAgents(co).length,
    enabled_agents: allAgents(co).filter((a) => a.enabled).length,
    departments: co.departments.length,
    projects: mine.map((r) => r.view),
  };
}
