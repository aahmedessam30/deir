// The one-time correction of spend recorded before the prices were fixed (the ledger's feature column came with
// that fix, as migration 10). A ledger row holds only a total, so the correction works per session and agent: it
// reads the session's transcripts again, up to where they were counted, with today's prices, takes away what was
// recorded after the fix (already right), and shares the rest among the older rows in the same proportions as
// before. Rows whose transcripts are gone, and rows from other sources, stay as they are.
import fs from 'node:fs';
import path from 'node:path';
import { homeDb, type Database } from './db/database.js';
import { findAgent, loadCompany, loadWorkspaceCompany } from './company.js';
import { usageFromTranscript } from './budget.js';
import { linkStatus } from './sync/link.js';
import { asString } from './util/coerce.js';
import type { Company } from './types.js';

const STORE = 'spend-reprice';
const SOURCE = 'claude-code-transcript';

/** What the correction changes (or would change, in a dry run). */
export interface RepriceResult {
  /** When the fixed prices started: rows from before were corrected. */
  since: string | null;
  before_usd: number;
  after_usd: number;
  rows_changed: number;
  /** Older rows kept as recorded: their transcripts are gone or could not be matched to them. */
  rows_kept: number;
  /** What those kept rows add up to. */
  kept_usd: number;
  /** The correction already ran on this database. */
  done_before?: string;
}

export class RepriceError extends Error {}

interface LedgerRow {
  seq: number;
  at: string;
  company: string;
  agent: string;
  usd: number;
  input_tokens: number;
  output_tokens: number;
  session: string | null;
}

interface Target {
  usd: number;
  input: number;
  output: number;
}

/** The session and agent a counted transcript belongs to: a session's own transcript is Horus's, a sub-agent's has its type. */
function ownerOf(transcript: string, company: Company | null): { session: string; agent: string } {
  const file = path.basename(transcript, '.jsonl');
  const dir = path.dirname(transcript);
  if (path.basename(dir) !== 'subagents') return { session: file, agent: 'chief-of-staff' };
  let type = '';
  try {
    type = asString((JSON.parse(fs.readFileSync(path.join(dir, `${file}.meta.json`), 'utf8')) as Record<string, unknown>).agentType);
  } catch {
    // no meta file: matched by session only, below
  }
  const role = type && company ? (findAgent(company, type)?.role ?? type) : type;
  return { session: path.basename(path.dirname(dir)), agent: role || '?' };
}

function companyOf(id: string, home: string, cache: Map<string, Company | null>): Company | null {
  if (!cache.has(id)) {
    let c: Company | null = null;
    try {
      c = loadCompany(id, home);
    } catch {
      try {
        c = loadWorkspaceCompany(home);
      } catch {
        c = null;
      }
    }
    cache.set(id, c);
  }
  return cache.get(id) ?? null;
}

const round = (n: number) => Number(n.toFixed(6));

/**
 * Corrects the spend recorded at the old prices, once. With `dryRun` it only says what would change. Refused on a
 * laptop linked to a server: the server keeps the rows it was sent, so the two would disagree.
 */
export function repriceOldSpend(home: string, opts: { dryRun?: boolean } = {}): RepriceResult {
  const db: Database = homeDb(home);
  const done = db.get<{ at: string }>('SELECT at FROM imports WHERE store = ? AND scope = ?', STORE, 'home');
  const since = db.get<{ applied_at: string }>('SELECT applied_at FROM schema_migrations WHERE version = 10')?.applied_at ?? null;
  const rows = db.all<LedgerRow & Record<string, never>>('SELECT seq, at, company, agent, usd, input_tokens, output_tokens, session FROM ledger_entries WHERE source = ? ORDER BY seq', SOURCE) as unknown as LedgerRow[];
  const total = (rs: LedgerRow[]) => round(rs.reduce((s, r) => s + r.usd, 0));
  const before = total(rows);
  if (done) return { since, before_usd: before, after_usd: before, rows_changed: 0, rows_kept: 0, kept_usd: 0, done_before: done.at };
  if (linkStatus(home).state !== 'unlinked') throw new RepriceError('this laptop is linked to a server, which keeps the costs it was sent; correcting them here only would make the two disagree');
  const old = since ? rows.filter((r) => r.at < since) : [];

  // What today's prices give for every counted transcript, per session and agent.
  const companies = new Map<string, Company | null>();
  const companyOfSession = new Map(rows.filter((r) => r.session).map((r) => [r.session!, r.company]));
  const targets = new Map<string, Target>();
  for (const c of db.all<{ transcript: string; lines: number }>('SELECT transcript, lines FROM transcript_cursors')) {
    let text: string;
    try {
      text = fs.readFileSync(c.transcript, 'utf8');
    } catch {
      continue;
    }
    const sessionGuess = ownerOf(c.transcript, null).session;
    const company = companyOfSession.has(sessionGuess) ? companyOf(companyOfSession.get(sessionGuess)!, home, companies) : null;
    const { session, agent } = ownerOf(c.transcript, company);
    const counted = `${text.split('\n').slice(0, Number(c.lines)).join('\n')}\n`;
    const { usage } = usageFromTranscript(counted, company?.prices ?? {}, 0);
    const key = `${session}\u0000${agent}`;
    const t = targets.get(key) ?? { usd: 0, input: 0, output: 0 };
    targets.set(key, { usd: t.usd + usage.usd, input: t.input + usage.input_tokens + usage.cache_write_tokens, output: t.output + usage.output_tokens });
  }

  const updates: { seq: number; usd: number; input: number; output: number }[] = [];
  let kept = 0;
  let keptUsd = 0;
  const groups = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    if (!r.session) continue;
    const key = `${r.session}\u0000${r.agent}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const oldSeqs = new Set(old.map((r) => r.seq));
  for (const [key, group] of groups) {
    const older = group.filter((r) => oldSeqs.has(r.seq));
    if (!older.length) continue;
    const target = targets.get(key);
    const newer = group.filter((r) => !oldSeqs.has(r.seq));
    const left: Target | null = target ? {
      usd: target.usd - newer.reduce((s, r) => s + r.usd, 0),
      input: target.input - newer.reduce((s, r) => s + r.input_tokens, 0),
      output: target.output - newer.reduce((s, r) => s + r.output_tokens, 0),
    } : null;
    const was = older.reduce((s, r) => s + r.usd, 0);
    if (!left || left.usd < 0 || left.input < 0 || left.output < 0 || was <= 0) {
      kept += older.length;
      keptUsd += was;
      continue;
    }
    const inWas = older.reduce((s, r) => s + r.input_tokens, 0) || 1;
    const outWas = older.reduce((s, r) => s + r.output_tokens, 0) || 1;
    for (const r of older) {
      updates.push({ seq: r.seq, usd: round((left.usd * r.usd) / was), input: Math.round((left.input * r.input_tokens) / inWas), output: Math.round((left.output * r.output_tokens) / outWas) });
    }
  }
  const loose = old.filter((r) => !r.session);
  kept += loose.length;
  keptUsd += loose.reduce((sum, r) => sum + r.usd, 0);
  const change = new Map(updates.map((u) => [u.seq, u.usd]));
  const after = round(rows.reduce((s, r) => s + (change.get(r.seq) ?? r.usd), 0));
  if (!opts.dryRun) {
    db.transaction(() => {
      for (const u of updates) db.run('UPDATE ledger_entries SET usd = ?, input_tokens = ?, output_tokens = ? WHERE seq = ?', u.usd, u.input, u.output, u.seq);
      db.run('INSERT INTO imports (store, scope, file, moved_to, rows, at) VALUES (?, ?, ?, NULL, ?, ?)', STORE, 'home', 'ledger_entries', updates.length, new Date().toISOString());
    });
  }
  return { since, before_usd: before, after_usd: after, rows_changed: updates.length, rows_kept: kept, kept_usd: round(keptUsd) };
}
