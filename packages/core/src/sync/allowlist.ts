// What a linked laptop sends to its server: an allowlist per record type. A field that is not listed here is
// never sent. Never sent at all: source code, diffs, file contents or names, prompts, transcripts, message
// and note text, commands, environment variables and local paths (a session's folder, the repo root, which
// is also the local project key). One exception, per project and off by default: a project set to share its
// criteria and plan text (setProjectTextSharing) sends, with each feature, the text of its acceptance criteria,
// the reviewers' reasons for sending one back, its brief and its plan (feature.text). Pure functions: a
// database row (and a feature's facts, read from its files by the outbox) in, the payload out.
import type { FeatureFacts } from '../feature-facts.js';
import type { HeavyStatus } from '../heavy-lock.js';
import { asRecord, asString } from '../util/coerce.js';

/** The record types that go up. */
export const SYNC_KINDS = ['session', 'feature', 'event', 'approval', 'spend', 'heavy'] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

/** Kinds whose record changes over time (sent again when it changes); the others are append-only. */
export const CHANGING_KINDS: readonly SyncKind[] = ['session', 'feature', 'approval', 'heavy'];

/** An approval's title is cut to this many characters: deciding on the server needs it, no more. */
export const TITLE_MAX = 200;

/**
 * Event `data` keys sent per event type. Every event type Deir writes has a row (a test checks that), and a
 * type with an empty list sends no `data`. An unknown type sends no `data` either.
 */
export const EVENT_DATA_KEYS: Readonly<Record<string, readonly string[]>> = {
  'session.started': ['kind', 'source'],
  handoff: ['from', 'to', 'status'],
  message: ['kind', 'to', 'thread'],
  'gate.result': ['gate', 'ok', 'missing'],
  'approval.requested': ['id', 'kind', 'decision'],
  'approval.decided': ['id', 'kind', 'decision'],
  'approval.withdrawn': ['id', 'kind'],
  'heavy.taken': ['kind', 'auto', 'waited_since', 'shared'],
  'heavy.released': ['kind', 'auto', 'waited_since', 'shared'],
  'feature.created': ['kind', 'lane', 'size', 'from', 'to', 'origin'],
  'feature.reclassified': ['kind', 'lane', 'size', 'from', 'to'],
  'release.created': ['version', 'features'],
  'release.feature_added': ['version', 'features'],
  'release.shipped': ['version', 'features'],
  'project.staff_changed': ['department', 'role', 'on'],
  'capability.swapped': ['capability', 'scope', 'skills', 'approval'],
  'stack.proposed': ['approval'],
  'stack.approved': ['approval'],
  // The runner: round numbers, results and criterion ids only; commands, file paths and reasons stay on the laptop.
  'run.red': ['acs'],
  'run.review': ['round', 'fails'],
  'run.round': ['round', 'result'],
  'run.stopped': ['round'],
  'run.resumed': ['limit'],
  'run.tests': [],
  'run.test_edit': [],
  // A sensitive change a person let through: the reason and the file names stay on the laptop.
  'security.skipped': [],
  // A criterion changed on the Features page: its id and add, edit or remove; never its text.
  'criteria.edited': ['id', 'action'],
  'agent.stopped': ['status'],
  // Types that send no data: the type, time and actor only.
  'agent.started': [],
  // A session's title is free text the person typed: it stays on the laptop.
  'session.named': [],
  'guard.set': [],
  'project.move': [],
  'release.marketing_requested': [],
  'stack.detected': [],
  'stack.set': [],
};

type Row = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'bigint' ? Number(v) : 0);
const json = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'string' || !v) return {};
  try {
    return asRecord(JSON.parse(v));
  } catch {
    return {};
  }
};

/** A plain JSON value only (no objects with unknown keys inside): strings, numbers, booleans, null, lists of those. */
function plain(v: unknown): unknown {
  if (v === null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return v;
  if (Array.isArray(v)) return v.filter((x) => x === null || ['boolean', 'number', 'string'].includes(typeof x));
  return undefined;
}

function pick(data: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (!(k in data)) continue;
    const v = plain(data[k]);
    if (v !== undefined) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A work_sessions row: never its folder (cwd), worktree paths or branch names. */
export function sessionPayload(r: Row): Record<string, unknown> {
  return {
    id: asString(r.id),
    kind: asString(r.kind),
    role: asString(r.role),
    feature: str(r.feature),
    lane: str(r.lane),
    started_at: asString(r.started_at),
    last_at: asString(r.last_at),
    ended_at: str(r.ended_at),
    ended_reason: str(r.ended_reason),
  };
}

/**
 * What a server says it accepts beyond the first payloads (GET /api/sync/projects, `accepts`). A laptop sends
 * the extra fields (feature.progress, spend.feature) and records (heavy.lock) only to a server that lists them, so an older
 * server never sees anything it would refuse.
 */
export const SYNC_EXTRAS = ['feature.progress', 'heavy.lock', 'spend.feature', 'feature.run', 'feature.text'] as const;
export type SyncExtra = (typeof SYNC_EXTRAS)[number];

/** Agent progress states a feature sends with `feature.progress`. */
export const AGENT_STATES = ['ready', 'working', 'done', 'blocked', 'failed', 'stopped'] as const;
/** Gate states a feature sends with `feature.progress`. */
export const GATE_STATES = ['pending', 'approved', 'rejected', 'pass', 'fail'] as const;

/** A role or gate name as a key: short, plain. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

/** Most criteria and closed rounds a feature sends. */
export const CRITERIA_MAX = 60;
export const ROUNDS_MAX = 20;
const AC_ID = /^AC-\d{1,3}$/;

/** A feature's runner state with no text in it (feature.run): criterion ids and verdicts, rounds, where it was started. */
function runPart(f: FeatureFacts): Record<string, unknown> {
  return {
    origin: f.origin,
    run: {
      round: f.round,
      failed_rounds: f.failed_rounds,
      limit: f.limit,
      stopped_at: f.stopped_at,
      criteria: f.criteria.filter((c) => AC_ID.test(c.id)).slice(0, CRITERIA_MAX).map((c) => ({ id: c.id, red: c.red, test: c.test, review: c.review, qa: c.qa })),
      rounds: f.rounds.slice(-ROUNDS_MAX).map((r) => ({ round: r.round, result: r.result, at: r.at, fails: r.fails.filter((x) => AC_ID.test(x.ac) && NAME.test(x.by)).slice(0, CRITERIA_MAX).map((x) => ({ ac: x.ac, by: x.by })) })),
    },
  };
}

/** The longest criterion text or reason sent. */
export const CRITERION_TEXT_MAX = 500;

/** The text a project shares when it is set to (feature.text): the criteria, the reasons a round failed, the brief and the plan. */
function textPart(f: FeatureFacts): Record<string, unknown> {
  const criteria: Record<string, string> = {};
  for (const c of f.criteria.slice(0, CRITERIA_MAX)) if (AC_ID.test(c.id) && c.text) criteria[c.id] = c.text.slice(0, CRITERION_TEXT_MAX);
  const reasons: Record<string, string> = {};
  for (const r of f.rounds.slice(-ROUNDS_MAX)) for (const x of r.fails) if (AC_ID.test(x.ac) && NAME.test(x.by) && x.reason) reasons[`${r.round}:${x.ac}:${x.by}`] = x.reason.slice(0, CRITERION_TEXT_MAX);
  return { criteria, reasons, brief: f.brief, plan: f.plan };
}

/** A feature's facts for its payload, and whether its project shares its criteria and plan text. */
export interface FeatureExtra {
  facts: FeatureFacts;
  share_text: boolean;
}

/**
 * A features row: the summary fields of its status, never the agents' notes, its branch or any feature
 * document. With `feature.progress`: also when it was opened, each agent's state and time, and each gate's state.
 * With `feature.run`: the runner's state (criterion ids and verdicts, rounds) and where it was started. With
 * `feature.text`: `text`, which is null unless the project shares its criteria and plan text.
 */
export function featurePayload(r: Row, extras: ReadonlySet<SyncExtra> = new Set(), extra?: FeatureExtra): Record<string, unknown> {
  const s = json(r.status_json);
  const out: Record<string, unknown> = {
    slug: asString(r.slug),
    title: asString(s.title, asString(r.slug)).slice(0, TITLE_MAX),
    kind: str(s.kind),
    lane: str(s.lane),
    size: str(s.size),
    stage: str(s.stage),
    updated_at: asString(r.updated_at),
  };
  if (extras.has('feature.progress')) {
    const agents: Record<string, { status: string; at: string }> = {};
    for (const [role, raw] of Object.entries(asRecord(s.agents)).slice(0, 40)) {
      const a = asRecord(raw);
      const status = asString(a.status);
      if (NAME.test(role) && (AGENT_STATES as readonly string[]).includes(status)) agents[role] = { status, at: asString(a.at) };
    }
    const gates: Record<string, string> = {};
    for (const [gate, state] of Object.entries(asRecord(s.gates)).slice(0, 20)) {
      if (NAME.test(gate) && typeof state === 'string' && (GATE_STATES as readonly string[]).includes(state)) gates[gate] = state;
    }
    Object.assign(out, { created_at: str(r.created_at), agents, gates });
  }
  if (extras.has('feature.run') && extra) Object.assign(out, runPart(extra.facts));
  if (extras.has('feature.text') && extra) out.text = extra.share_text ? textPart(extra.facts) : null;
  return out;
}

/** An events row: type, time, actor, feature, session, and the `data` keys of its type only. */
export function eventPayload(r: Row): Record<string, unknown> {
  const type = asString(r.type);
  const data = pick(json(r.data_json), EVENT_DATA_KEYS[type] ?? []);
  return {
    seq: num(r.id),
    type,
    at: asString(r.at),
    actor: str(r.actor),
    feature: str(r.feature),
    session: str(r.session),
    ...(data ? { data } : {}),
  };
}

/** An approvals row: never the decider's note or its data, except a budget's amount, scope and period. */
export function approvalPayload(r: Row): Record<string, unknown> {
  const kind = asString(r.kind);
  const data = kind === 'budget' ? pick(json(r.data_json), ['add_usd', 'scope', 'period']) : undefined;
  return {
    id: asString(r.id),
    kind,
    title: asString(r.title).slice(0, TITLE_MAX),
    feature: str(r.feature),
    ref: str(r.ref),
    requested_by: asString(r.requested_by),
    requested_at: asString(r.requested_at),
    status: asString(r.status),
    decided_by: str(r.decided_by),
    decided_at: str(r.decided_at),
    source: str(r.source),
    ...(data ? { data } : {}),
  };
}

/** A ledger_entries row: the numbers, never the transcript they were counted from. With `spend.feature`: its feature too. */
export function spendPayload(r: Row, extras: ReadonlySet<SyncExtra> = new Set()): Record<string, unknown> {
  return {
    seq: num(r.seq),
    day: asString(r.day),
    at: asString(r.at),
    agent: asString(r.agent),
    usd: num(r.usd),
    input_tokens: num(r.input_tokens),
    output_tokens: num(r.output_tokens),
    source: asString(r.source),
    session: str(r.session),
    ...(extras.has('spend.feature') ? { feature: str(r.feature) } : {}),
  };
}

/** An id that is safe to send as it is: no spaces, no slashes (so never a path or a command). */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

/**
 * The heavy lock (`heavy.lock`): who holds it (a label and the session), since when, and how many wait. Never
 * its command, branch, commit, process or machine, nor the lock file. The label is the feature, or a fixed
 * word: a branch name or the text of another tool's lock file stays on the laptop. A dead holder is not sent:
 * its lock is free to take.
 */
export function heavyPayload(status: HeavyStatus, at: string): Record<string, unknown> {
  const h = status.holder && !status.holder.stale ? status.holder : null;
  const id = (v: string | undefined) => (v && PLAIN_ID.test(v) ? v : null);
  const since = h ? Date.parse(h.since) : NaN;
  return {
    at,
    holder: h
      ? {
          label: id(h.feature) ?? (h.pid < 0 ? 'repo lock' : h.session ? 'session' : 'terminal'),
          session: id(h.session),
          since: Number.isFinite(since) ? new Date(since).toISOString() : at,
        }
      : null,
    waiting: status.waiting.length,
  };
}

/** The payload of a row of `kind`, with the extra fields the server accepts. */
export function payloadOf(kind: Exclude<SyncKind, 'heavy'>, row: Row, extras: ReadonlySet<SyncExtra> = new Set(), feature?: FeatureExtra): Record<string, unknown> {
  switch (kind) {
    case 'session':
      return sessionPayload(row);
    case 'feature':
      return featurePayload(row, extras, feature);
    case 'event':
      return eventPayload(row);
    case 'approval':
      return approvalPayload(row);
    case 'spend':
      return spendPayload(row, extras);
  }
}
