// Budget: a spend ledger (DEIR_HOME/deir.db; the old ledger.jsonl is imported once) and optional budgets. An organization (company.yaml)
// and a project (the DEIR_HOME registry, else .deir/project.yaml) each have `{ mode: unlimited }` (the
// default, never blocks) or `{ mode: limited, monthly_usd, daily_usd? }`; per-agent caps and a feature's limit are optional.
// Spend is estimated from Claude Code transcripts by the Stop and SubagentStop hooks and recorded either
// way. Over a cap, the PreToolUse hook blocks every tool call until the human approves a "budget" raise.
import fs from 'node:fs';
import path from 'node:path';
import { homePaths } from './paths.js';
import { nowIso, readJson, readJsonl, readText, today } from './util/fs.js';
import { homeDb, type Database } from './db/database.js';
import { importOnce } from './db/legacy-import.js';
import { asNumber, asRecord, asString } from './util/coerce.js';
import { sha256 } from './util/hash.js';
import { listApprovals, requestApproval } from './approvals.js';
import { UNLIMITED } from './budget-policy.js';
import { allProjectRoots, findProjectEntry } from './project.js';
import { orgOf } from './company.js';
import { hasFeature, loadFeature } from './features.js';
import { messageUsd } from './prices.js';
import type { AgentCaps, Approval, BudgetPolicy, Company, PriceTable, Project } from './types.js';

/** One line of the ledger. */
export interface LedgerEntry {
  day: string;
  at: string;
  company: string;
  project: string;
  agent: string;
  usd: number;
  input_tokens: number;
  output_tokens: number;
  source: string;
  /** The Claude Code session the spend came from (hook entries), for cost per session. */
  session?: string;
  /** The feature that was worked on; absent when there was none, or the entry is from before it was recorded. */
  feature?: string;
  /** On a server: the linked laptop that sent it (null for spend recorded on this machine). */
  device_id?: string | null;
}

/** Token usage summed from a transcript. */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  usd: number;
}

/** This month as YYYY-MM. */
export function thisMonth(day = today()): string {
  return day.slice(0, 7);
}

/** The project's budget: the DEIR_HOME registry entry wins, then .deir/project.yaml, else unlimited. */
export function projectBudget(home: string, company: Company, project: Project): BudgetPolicy {
  return findProjectEntry(orgOf(company), project.id, home)?.budget ?? project.budget ?? UNLIMITED;
}

/** Per-agent caps: the project's caps, field by field over the organization's. */
export function agentCaps(home: string, company: Company, project: Project): AgentCaps {
  return { ...(company.budget.per_agent ?? {}), ...(projectBudget(home, company, project).per_agent ?? {}) };
}

function toEntry(v: unknown): LedgerEntry {
  const r = asRecord(v);
  return {
    day: asString(r.day),
    at: asString(r.at),
    company: asString(r.company),
    project: asString(r.project),
    agent: asString(r.agent),
    usd: asNumber(r.usd),
    input_tokens: asNumber(r.input_tokens),
    output_tokens: asNumber(r.output_tokens),
    source: asString(r.source),
    ...(asString(r.session) ? { session: asString(r.session) } : {}),
  };
}

function insertEntry(db: Database, e: LedgerEntry): void {
  db.run(
    'INSERT INTO ledger_entries (day, at, company, project, agent, usd, input_tokens, output_tokens, source, session, feature) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    e.day, e.at, e.company, e.project, e.agent, e.usd, Math.round(e.input_tokens), Math.round(e.output_tokens), e.source, e.session ?? null, e.feature ?? null,
  );
}

const PUT_CURSOR = `INSERT INTO transcript_cursors (key, transcript, lines, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (key) DO UPDATE SET transcript = excluded.transcript, lines = excluded.lines, updated_at = excluded.updated_at`;

/** The DEIR_HOME database, with the old ledger and transcript counters imported once. */
function ledgerDb(home: string): Database {
  const db = homeDb(home);
  importOnce(db, 'ledger', 'home', homePaths(home).ledger, (file) => {
    const rows = readJsonl(file).map(toEntry).filter((e) => e.day);
    for (const e of rows) insertEntry(db, e);
    return rows.length;
  });
  importOnce(db, 'transcripts', 'home', homePaths(home).sessions, (dir) => {
    let n = 0;
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const r = asRecord(readJson(path.join(dir, name), {}));
      const transcript = asString(r.transcript);
      if (!transcript) continue;
      db.run(PUT_CURSOR, name.slice(0, -5), transcript, Math.round(asNumber(r.lines)), nowIso());
      n++;
    }
    return n;
  });
  return db;
}

function fromRow(r: unknown): LedgerEntry {
  const { seq: _seq, session, feature, ...rest } = r as LedgerEntry & { seq: number; session: string | null; feature: string | null };
  return { ...rest, ...(session ? { session } : {}), ...(feature ? { feature } : {}) };
}

/** Every ledger entry, oldest first. */
export function readLedger(home: string): LedgerEntry[] {
  return ledgerDb(home).all('SELECT * FROM ledger_entries ORDER BY seq').map(fromRow);
}

/** The ledger entries of one project (company "" for a standalone one), oldest first. */
export function projectLedger(home: string, company: string, project: string): LedgerEntry[] {
  return ledgerDb(home).all('SELECT * FROM ledger_entries WHERE company = ? AND project = ? ORDER BY seq', company, project).map(fromRow);
}

/** Append spend to the ledger, from any tool (`source` names it). Spend is always recorded, whatever the budget. */
export function recordSpend(home: string, entry: Omit<LedgerEntry, 'day' | 'at'> & { day?: string }): LedgerEntry {
  const e: LedgerEntry = { day: entry.day ?? today(), at: nowIso(), ...entry } as LedgerEntry;
  insertEntry(ledgerDb(home), e);
  return e;
}

/** What to sum: an organization, optionally one project, optionally one agent; a day or a month. */
export interface SpendQuery {
  company: string;
  project?: string;
  agent?: string;
  /** YYYY-MM-DD (a day) or YYYY-MM (a month). Default: today. */
  period?: string;
}

function sumSpend(entries: LedgerEntry[], q: SpendQuery): { usd: number; tokens: number } {
  const period = q.period ?? today();
  let usd = 0;
  let tokens = 0;
  for (const e of entries) {
    if (!e.day.startsWith(period) || e.company !== q.company) continue;
    if (q.project && e.project !== q.project) continue;
    if (q.agent && e.agent !== q.agent) continue;
    usd += e.usd;
    tokens += e.input_tokens + e.output_tokens;
  }
  return { usd, tokens };
}

/** Spend of an organization, a project or one agent, for a day (YYYY-MM-DD) or a month (YYYY-MM). */
export function spent(home: string, q: SpendQuery): { usd: number; tokens: number } {
  return sumSpend(readLedger(home), q);
}

/** Who a cap belongs to. */
export type BudgetScope = 'organization' | 'project' | 'feature' | 'agent';
/** Which period a cap covers; a feature's covers all of its work. */
export type BudgetPeriod = 'day' | 'month' | 'total';

/** The cap that stopped work. */
export interface BudgetBlock {
  scope: BudgetScope;
  period: BudgetPeriod;
  /** YYYY-MM-DD or YYYY-MM; for a feature, its slug. */
  key: string;
  agent?: string;
  spentUsd: number;
  /** The cap including approved raises. */
  limitUsd: number;
  /** The cap as configured (what one raise adds). */
  baseUsd: number;
}

/** Spend and caps of one scope (organization or project). */
export interface ScopeStatus {
  policy: BudgetPolicy;
  spentTodayUsd: number;
  spentMonthUsd: number;
  /** Caps including approved raises; null when there is none (unlimited). */
  dailyLimitUsd: number | null;
  monthlyLimitUsd: number | null;
}

/** Result of a budget check. */
export interface BudgetCheck {
  ok: boolean;
  reason?: string;
  blocked?: BudgetBlock;
  /** The project's spend today (kept for old readers). */
  spentUsd: number;
  project: ScopeStatus;
  organization: ScopeStatus;
}

/** Ids of approved "budget" raises that match a cap, and the USD they add. */
function raiseMatches(a: Approval, scope: BudgetScope, period: BudgetPeriod, key: string, agent?: string): boolean {
  if (a.kind !== 'budget' || a.status !== 'approved') return false;
  const d = asRecord(a.data);
  const s = asString(d.scope);
  if (!s) return scope === 'project' && period === 'day' && asString(d.day) === key; // raises written before budgets were optional
  return s === scope && asString(d.period) === period && asString(d.key) === key && (scope !== 'agent' || asString(d.agent) === agent);
}

/** Extra USD the human approved for one cap. Organization raises count from every project of the org. */
export function approvedRaiseUsd(home: string, company: Company, project: Project, scope: BudgetScope, period: BudgetPeriod, key: string, agent?: string): number {
  const roots = new Set([project.root]);
  if (scope === 'organization') for (const { entry } of allProjectRoots(home, [orgOf(company)])) roots.add(entry.local_path ?? entry.path);
  let usd = 0;
  for (const root of roots) {
    for (const a of listApprovals(root)) if (raiseMatches(a, scope, period, key, agent)) usd += asNumber(asRecord(a.data).add_usd);
  }
  return usd;
}

/** The most a feature may cost: as set, and with the raises approved since. Null when it is unlimited. */
export function featureLimit(root: string, slug: string): { baseUsd: number; limitUsd: number } | null {
  const budget = hasFeature(root, slug) ? loadFeature(root, slug).budget : undefined;
  if (!budget) return null;
  let limitUsd = budget.max_usd;
  for (const a of listApprovals(root)) {
    if (raiseMatches(a, 'feature', 'total', slug) && (a.decided_at ?? '') >= budget.set_at) limitUsd += asNumber(asRecord(a.data).add_usd);
  }
  return { baseUsd: budget.max_usd, limitUsd };
}

/**
 * Check the organization, the project and (optionally) the feature worked on and one agent against their
 * caps, including approved raises. An unlimited budget with no per-agent caps never blocks.
 */
export function checkBudget(home: string, company: Company, project: Project, agent?: string, feature?: string): BudgetCheck {
  const ledger = readLedger(home);
  const day = today();
  const month = thisMonth(day);
  const orgPolicy = company.budget;
  const projPolicy = projectBudget(home, company, project);
  const caps = agentCaps(home, company, project);

  const status = (policy: BudgetPolicy, scope: 'organization' | 'project'): ScopeStatus => {
    const q = { company: company.id, ...(scope === 'project' ? { project: project.id } : {}) };
    const limited = policy.mode === 'limited';
    return {
      policy,
      spentTodayUsd: sumSpend(ledger, { ...q, period: day }).usd,
      spentMonthUsd: sumSpend(ledger, { ...q, period: month }).usd,
      dailyLimitUsd: limited && policy.daily_usd !== undefined ? policy.daily_usd + approvedRaiseUsd(home, company, project, scope, 'day', day) : null,
      monthlyLimitUsd: limited && policy.monthly_usd !== undefined ? policy.monthly_usd + approvedRaiseUsd(home, company, project, scope, 'month', month) : null,
    };
  };
  const organization = status(orgPolicy, 'organization');
  const proj = status(projPolicy, 'project');
  const result: BudgetCheck = { ok: true, spentUsd: proj.spentTodayUsd, project: proj, organization };

  const block = (b: BudgetBlock, who: string): BudgetCheck => ({
    ...result,
    ok: false,
    blocked: b,
    reason: `${who} spent $${b.spentUsd.toFixed(2)} ${b.period === 'day' ? 'today' : 'this month'} (${b.period === 'day' ? 'daily' : 'monthly'} cap $${b.limitUsd})`,
  });
  const scopes: [ScopeStatus, 'organization' | 'project', string][] = [
    [organization, 'organization', `organization ${company.id}`],
    [proj, 'project', `project ${project.id}`],
  ];
  for (const [st, scope, who] of scopes) {
    if (st.monthlyLimitUsd !== null && st.spentMonthUsd >= st.monthlyLimitUsd) {
      return block({ scope, period: 'month', key: month, spentUsd: st.spentMonthUsd, limitUsd: st.monthlyLimitUsd, baseUsd: st.policy.monthly_usd ?? 0 }, who);
    }
    if (st.dailyLimitUsd !== null && st.spentTodayUsd >= st.dailyLimitUsd) {
      return block({ scope, period: 'day', key: day, spentUsd: st.spentTodayUsd, limitUsd: st.dailyLimitUsd, baseUsd: st.policy.daily_usd ?? 0 }, who);
    }
  }
  const cap = feature ? featureLimit(project.root, feature) : null;
  if (feature && cap) {
    const spentUsd = ledger.reduce((n, e) => (e.company === company.id && e.project === project.id && e.feature === feature ? n + e.usd : n), 0);
    if (spentUsd >= cap.limitUsd) {
      return { ...result, ok: false, blocked: { scope: 'feature', period: 'total', key: feature, spentUsd, ...cap }, reason: `feature ${feature} spent $${spentUsd.toFixed(2)} in all (limit $${cap.limitUsd})` };
    }
  }
  if (agent) {
    const q = { company: company.id, project: project.id, agent };
    for (const [period, key, cap] of [['month', month, caps.monthly_usd], ['day', day, caps.daily_usd]] as const) {
      if (cap === undefined) continue;
      const spentUsd = sumSpend(ledger, { ...q, period: key }).usd;
      const limitUsd = cap + approvedRaiseUsd(home, company, project, 'agent', period, key, agent);
      if (spentUsd >= limitUsd) return block({ scope: 'agent', period, key, agent, spentUsd, limitUsd, baseUsd: cap }, `${agent} on ${project.id}`);
    }
  }
  return result;
}

/**
 * Ask the human to raise the cap that stopped work, by the cap's own amount (one pending request per
 * cap and period). The raise counts for that day or month only; a feature's, until its limit is set again.
 */
export function requestBudgetRaise(company: Company, project: Project, check: BudgetCheck): Approval {
  const b = check.blocked;
  if (!b) throw new Error('nothing to raise: the budget check passed');
  if (b.scope === 'feature') {
    return requestApproval(project.root, {
      kind: 'budget',
      title: `Raise the budget of feature ${b.key} by $${b.baseUsd}: ${check.reason ?? 'limit reached'}`,
      feature: b.key,
      ref: `budget-feature-${b.key}`,
      requested_by: 'deir',
      data: { scope: b.scope, period: b.period, key: b.key, add_usd: b.baseUsd },
    });
  }
  const who = b.scope === 'organization' ? `organization ${company.id}` : b.scope === 'project' ? `project ${project.id}` : `${b.agent} on ${project.id}`;
  return requestApproval(project.root, {
    kind: 'budget',
    title: `Raise the ${b.period === 'day' ? 'daily' : 'monthly'} budget of ${who} by $${b.baseUsd} for ${b.key}: ${check.reason ?? 'cap reached'}`,
    ref: `budget-${b.scope}-${b.period}-${b.key}${b.agent ? `-${b.agent}` : ''}`,
    requested_by: 'deir',
    data: { scope: b.scope, period: b.period, key: b.key, add_usd: b.baseUsd, ...(b.agent ? { agent: b.agent } : {}) },
  });
}

/** Spend per agent for a day, for reports. */
export function budgetReport(home: string, day = today()): { company: string; project: string; agent: string; usd: number; tokens: number }[] {
  const rows = new Map<string, { company: string; project: string; agent: string; usd: number; tokens: number }>();
  for (const e of readLedger(home)) {
    if (e.day !== day) continue;
    const k = `${e.company}/${e.project}/${e.agent}`;
    const r = rows.get(k) ?? { company: e.company, project: e.project, agent: e.agent, usd: 0, tokens: 0 };
    r.usd += e.usd;
    r.tokens += e.input_tokens + e.output_tokens;
    rows.set(k, r);
  }
  return [...rows.values()];
}

/** How far back a message that began before the offset is looked for: its lines are never this far apart. */
const LOOK_BACK_LINES = 400;

/**
 * Sum the usage of assistant messages in a Claude Code transcript (JSONL), starting at a line offset.
 * Claude Code writes a message over several lines (one per content block) with the same id: it counts once,
 * with the largest output count, which can come with a later line. Of a message that began before the offset,
 * only what the new lines add counts. Prices: see messageUsd.
 */
export function usageFromTranscript(text: string, prices: PriceTable, fromLine = 0): { usage: Usage; lines: number } {
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, usd: 0 };
  const add = (model: string, u: Record<string, unknown>, sign: 1 | -1) => {
    usage.input_tokens += sign * asNumber(u.input_tokens);
    usage.output_tokens += sign * asNumber(u.output_tokens);
    usage.cache_read_tokens += sign * asNumber(u.cache_read_input_tokens);
    usage.cache_write_tokens += sign * asNumber(u.cache_creation_input_tokens);
    usage.usd += sign * messageUsd(model, u, prices);
  };
  /** The usage each message was counted with. */
  const counted = new Map<string, Record<string, unknown>>();
  const lines = text.split('\n');
  const complete = lines.length - 1; // the last element is '' or a line still being written
  for (let i = Math.max(0, fromLine - LOOK_BACK_LINES); i < complete; i++) {
    const line = lines[i] ?? '';
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = asRecord(JSON.parse(line) as unknown);
    } catch {
      continue;
    }
    const msg = asRecord(r.message);
    const u = asRecord(msg.usage);
    if (r.type !== 'assistant' || !Object.keys(u).length) continue;
    const id = asString(msg.id);
    const model = asString(msg.model);
    const before = id ? counted.get(id) : undefined;
    if (before && asNumber(u.output_tokens) <= asNumber(before.output_tokens)) continue;
    if (id) counted.set(id, u);
    if (i < fromLine) continue; // counted by an earlier call
    if (before) add(model, before, -1);
    add(model, u, 1);
  }
  return { usage, lines: Math.max(fromLine, complete) };
}

/** Whose spend a transcript is: the session it came from, and the feature the session worked on. */
export interface SpendOf {
  session?: string;
  feature?: string;
}

/** Record the new spend in a transcript since the last call for the same file. Returns the entry, if any. */
export function recordTranscriptSpend(home: string, company: Company, project: Project, agent: string, transcriptPath: string, of: SpendOf = {}): LedgerEntry | null {
  const text = readText(transcriptPath);
  if (!text) return null;
  const key = sha256(path.resolve(transcriptPath)).slice(0, 24);
  const db = ledgerDb(home);
  // Read, move the counter and record in one transaction: two hooks on the same transcript never count a line twice.
  return db.transaction(() => {
    const from = Number((db.get('SELECT lines FROM transcript_cursors WHERE key = ?', key) as { lines: number } | undefined)?.lines ?? 0);
    const { usage, lines } = usageFromTranscript(text, company.prices, from);
    db.run(PUT_CURSOR, key, transcriptPath, lines, nowIso());
    if (!usage.input_tokens && !usage.output_tokens) return null;
    return recordSpend(home, {
      company: company.id,
      project: project.id,
      agent,
      usd: Number(usage.usd.toFixed(6)),
      input_tokens: usage.input_tokens + usage.cache_write_tokens,
      output_tokens: usage.output_tokens,
      source: 'claude-code-transcript',
      ...(of.session ? { session: of.session } : {}),
      ...(of.feature ? { feature: of.feature } : {}),
    });
  });
}
