// Budget: a spend ledger (DEIR_HOME/deir.db; the old ledger.jsonl is imported once) and optional budgets. An organization (company.yaml)
// and a project (the DEIR_HOME registry, else .deir/project.yaml) each have `{ mode: unlimited }` (the
// default, never blocks) or `{ mode: limited, monthly_usd, daily_usd? }`; per-agent caps are optional.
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
import type { AgentCaps, Approval, BudgetPolicy, Company, ModelTier, PriceTable, Project } from './types.js';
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
    'INSERT INTO ledger_entries (day, at, company, project, agent, usd, input_tokens, output_tokens, source, session) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    e.day, e.at, e.company, e.project, e.agent, e.usd, Math.round(e.input_tokens), Math.round(e.output_tokens), e.source, e.session ?? null,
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

/** Every ledger entry, oldest first. */
export function readLedger(home: string): LedgerEntry[] {
  return ledgerDb(home).all('SELECT * FROM ledger_entries ORDER BY seq').map((r) => {
    const { seq: _seq, session, ...rest } = r as unknown as LedgerEntry & { seq: number; session: string | null };
    return { ...rest, ...(session ? { session } : {}) };
  });
}

/** Append spend to the ledger. Spend is always recorded, whatever the budget. */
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
export type BudgetScope = 'organization' | 'project' | 'agent';
/** Which period a cap covers. */
export type BudgetPeriod = 'day' | 'month';

/** The cap that stopped work. */
export interface BudgetBlock {
  scope: BudgetScope;
  period: BudgetPeriod;
  /** YYYY-MM-DD or YYYY-MM. */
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

/**
 * Check the organization, the project and (optionally) one agent against their caps, including
 * approved raises. An unlimited budget with no per-agent caps never blocks.
 */
export function checkBudget(home: string, company: Company, project: Project, agent?: string): BudgetCheck {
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
 * cap and period). The raise counts for that day or month only.
 */
export function requestBudgetRaise(company: Company, project: Project, check: BudgetCheck): Approval {
  const b = check.blocked;
  if (!b) throw new Error('nothing to raise: the budget check passed');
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

function tierOf(model: string): ModelTier {
  if (/opus/i.test(model)) return 'opus';
  if (/haiku/i.test(model)) return 'haiku';
  return 'sonnet';
}

/**
 * Sum the usage of assistant messages in a Claude Code transcript (JSONL), starting at a line offset.
 * Messages are counted once per message id. Cache reads cost 0.1x input, cache writes 1.25x.
 */
export function usageFromTranscript(text: string, prices: PriceTable, fromLine = 0): { usage: Usage; lines: number } {
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, usd: 0 };
  const seen = new Set<string>();
  const lines = text.split('\n');
  const complete = lines.length - 1; // the last element is '' or a line still being written
  for (const line of lines.slice(fromLine, complete)) {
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
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const price = prices[tierOf(asString(msg.model))];
    const inp = asNumber(u.input_tokens);
    const out = asNumber(u.output_tokens);
    const cr = asNumber(u.cache_read_input_tokens);
    const cw = asNumber(u.cache_creation_input_tokens);
    usage.input_tokens += inp;
    usage.output_tokens += out;
    usage.cache_read_tokens += cr;
    usage.cache_write_tokens += cw;
    usage.usd += ((inp + cw * 1.25 + cr * 0.1) * price.input + out * price.output) / 1_000_000;
  }
  return { usage, lines: Math.max(fromLine, complete) };
}

/** Record the new spend in a transcript since the last call for the same file. Returns the entry, if any. */
export function recordTranscriptSpend(home: string, company: Company, project: Project, agent: string, transcriptPath: string, session?: string): LedgerEntry | null {
  const text = readText(transcriptPath);
  if (!text) return null;
  const key = sha256(path.resolve(transcriptPath)).slice(0, 24);
  const db = ledgerDb(home);
  // Read and move the counter in one transaction: two hooks on the same transcript never count a line twice.
  const usage = db.transaction(() => {
    const from = Number((db.get('SELECT lines FROM transcript_cursors WHERE key = ?', key) as { lines: number } | undefined)?.lines ?? 0);
    const counted = usageFromTranscript(text, company.prices, from);
    db.run(PUT_CURSOR, key, transcriptPath, counted.lines, nowIso());
    return counted.usage;
  });
  if (!usage.input_tokens && !usage.output_tokens) return null;
  return recordSpend(home, {
    company: company.id,
    project: project.id,
    agent,
    usd: Number(usage.usd.toFixed(4)),
    input_tokens: usage.input_tokens + usage.cache_write_tokens,
    output_tokens: usage.output_tokens,
    source: 'claude-code-transcript',
    ...(session ? { session } : {}),
  });
}
