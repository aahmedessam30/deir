// The server's half of the push: checks every item strictly, then applies the batch in one transaction, in
// order, and answers per item. The user and the device come from the token only, never from the body. An
// item for a project that is not on this server, or that the user is not a member of (member or stronger),
// is rejected with project_not_shared.
//
// Synced rows land in the tables the dashboard reads, keyed "org/id" ("-/id" standalone), with user_id,
// device_id and origin_seq. Append-only kinds (events, spend) are unique on (device, local row number), so a
// resend is a duplicate. Changing kinds (sessions, features, approvals, the heavy lock) are kept only when the incoming
// version is newer than or equal to the stored one, so an old resend cannot undo a newer state.
import {
  AGENT_STATES, BRIEF_MAX, canProject, CRITERIA_MAX, CRITERION_TEXT_MAX, FEATURE_ORIGINS, findProjectEntry, GATE_STATES, getUser, PLAN_MAX, ROUNDS_MAX, SYNC_KINDS, TITLE_MAX,
  type Database, type Principal, type PushResult, type SyncKind,
} from '@deir/core';
import { readLocks, writeLock } from '../../common/synced.js';

/** Most items in one push. */
export const MAX_PUSH_ITEMS = 500;

/** The linked laptop behind a request (from its token). */
export interface SyncDevice {
  id: string;
  user_id: string;
  name: string;
}

/** A refusal of the whole batch. */
export class BatchError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'BatchError';
  }
}

class ItemError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

/** A strict schema check: only the listed keys, each of its type. */
function shape(v: unknown, fields: Record<string, (x: unknown) => boolean>): Obj {
  if (!isObj(v)) throw new ItemError('payload_invalid');
  for (const k of Object.keys(v)) if (!(k in fields)) throw new ItemError('payload_invalid');
  for (const [k, ok] of Object.entries(fields)) if (!ok(v[k])) throw new ItemError('payload_invalid');
  return v;
}

const text = (max: number) => (x: unknown) => typeof x === 'string' && x.length <= max;
const nonEmpty = (max: number) => (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= max;
const optText = (max: number) => (x: unknown) => x === undefined || x === null || text(max)(x);
const id = (x: unknown) => typeof x === 'string' && ID.test(x);
const optId = (x: unknown) => x === undefined || x === null || id(x);
const iso = (x: unknown) => typeof x === 'string' && ISO.test(x);
const optIso = (x: unknown) => x === undefined || x === null || iso(x);
const seq = (x: unknown) => Number.isSafeInteger(x) && (x as number) > 0;
const count = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0;
const money = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < 1e9;
const oneOf = (...vals: string[]) => (x: unknown) => typeof x === 'string' && vals.includes(x);
const optOneOf = (...vals: string[]) => (x: unknown) => x === undefined || x === null || oneOf(...vals)(x);
const plainValue = (x: unknown): boolean =>
  x === null || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.length <= 200) ||
  (Array.isArray(x) && x.length <= 100 && x.every((y) => y === null || typeof y === 'boolean' || typeof y === 'number' || (typeof y === 'string' && y.length <= 200)));
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:@-]{0,127}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
/** A feature's agents (feature.progress): role -> { status, at }. */
const agentMap = (x: unknown) =>
  x === undefined ||
  (isObj(x) && Object.keys(x).length <= 40 && Object.entries(x).every(([k, v]) => NAME.test(k) && isObj(v) && Object.keys(v).every((f) => f === 'status' || f === 'at') && oneOf(...AGENT_STATES)(v.status) && (v.at === '' || iso(v.at))));
/** A feature's gates (feature.progress): gate -> state. */
const gateMap = (x: unknown) => x === undefined || (isObj(x) && Object.keys(x).length <= 20 && Object.entries(x).every(([k, v]) => NAME.test(k) && oneOf(...GATE_STATES)(v)));
/** Who holds a heavy lock (heavy.lock): a label with no slash in it, the session, and since when. */
const lockHolder = (x: unknown) =>
  x === null ||
  (isObj(x) && Object.keys(x).every((k) => k === 'label' || k === 'session' || k === 'since') && typeof x.label === 'string' && LABEL.test(x.label) && optId(x.session) && iso(x.since));
const AC = /^AC-\d{1,3}$/;
const list = (max: number, each: (y: unknown) => boolean) => (x: unknown) => Array.isArray(x) && x.length <= max && x.every(each);
const bool = (x: unknown) => typeof x === 'boolean';
const optVerdict = optOneOf('PASS', 'FAIL');
/** A feature's runner state (feature.run): criterion ids and verdicts, and the closed rounds; no text. */
const runShape = (x: unknown) => {
  if (x === undefined) return true;
  if (!isObj(x)) return false;
  try {
    shape(x, {
      round: count, failed_rounds: count, limit: count, stopped_at: optIso,
      criteria: list(CRITERIA_MAX, (c) => isObj(c) && !!shape(c, { id: (v) => typeof v === 'string' && AC.test(v), red: bool, test: oneOf('pass', 'fail', 'missing'), review: optVerdict, qa: optVerdict })),
      rounds: list(ROUNDS_MAX, (r) => isObj(r) && !!shape(r, {
        round: count, result: oneOf('PASS', 'FAIL'), at: (v) => v === '' || iso(v),
        fails: list(CRITERIA_MAX, (f) => isObj(f) && !!shape(f, { ac: (v) => typeof v === 'string' && AC.test(v), by: (v) => typeof v === 'string' && NAME.test(v) })),
      })),
    });
    return true;
  } catch {
    return false;
  }
};
const textMap = (max: number, key: RegExp) => (x: unknown) => isObj(x) && Object.keys(x).length <= max && Object.entries(x).every(([k, v]) => key.test(k) && text(CRITERION_TEXT_MAX)(v));
const optLong = (max: number) => (x: unknown) => x === null || text(max)(x);
/** The criteria and plan text of a project that shares it (feature.text); null when it does not. */
const textShape = (x: unknown) => {
  if (x === undefined || x === null) return true;
  if (!isObj(x)) return false;
  try {
    shape(x, { criteria: textMap(CRITERIA_MAX, AC), reasons: textMap(CRITERIA_MAX * ROUNDS_MAX, /^\d{1,4}:AC-\d{1,3}:[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/), brief: optLong(BRIEF_MAX), plan: optLong(PLAN_MAX) });
    return true;
  } catch {
    return false;
  }
};
const smallData = (x: unknown) => x === undefined || (isObj(x) && Object.keys(x).length <= 10 && Object.entries(x).every(([k, v]) => k.length <= 40 && plainValue(v)));

const SCHEMAS: Record<SyncKind, Record<string, (x: unknown) => boolean>> = {
  session: {
    id: id, kind: oneOf('horus', 'work', 'direct'), role: nonEmpty(80), feature: optId, lane: optText(40),
    started_at: iso, last_at: iso, ended_at: optIso, ended_reason: optText(80),
  },
  feature: {
    slug: id, title: text(TITLE_MAX), kind: optText(20), lane: optText(40), size: optOneOf('small', 'large'), stage: optText(40), updated_at: iso,
    // feature.progress (optional: older laptops do not send them)
    created_at: optIso, agents: agentMap, gates: gateMap,
    // feature.run and feature.text (optional: older laptops do not send them)
    origin: optOneOf(...FEATURE_ORIGINS), run: runShape, text: textShape,
  },
  event: {
    seq: seq, type: nonEmpty(80), at: iso, actor: optText(120), feature: optId, session: optId, data: smallData,
  },
  approval: {
    id: (x) => typeof x === 'string' && /^ap-[0-9a-f]{6}$/.test(x), kind: nonEmpty(20), title: text(TITLE_MAX), feature: optId, ref: optText(200),
    requested_by: nonEmpty(120), requested_at: iso, status: oneOf('pending', 'approved', 'rejected', 'withdrawn'), decided_by: optText(120), decided_at: optIso,
    source: optOneOf('chat', 'dashboard', 'cli', 'server'), data: smallData,
  },
  spend: {
    seq: seq, day: (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x), at: iso, agent: nonEmpty(80), usd: money,
    input_tokens: count, output_tokens: count, source: nonEmpty(80), session: optId,
    // spend.feature (optional: older laptops do not send it)
    feature: optId,
  },
  // heavy.lock: the laptop's heavy lock of a project, never its command
  heavy: { at: iso, holder: lockHolder, waiting: count },
};

const SAFE_ORG = /^[a-z0-9][a-z0-9-]*$/i;
const SAFE_PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface Item {
  key: string;
  kind: SyncKind;
  org: string | null;
  project: string;
  payload: Obj;
}

/** The server's key of a synced project: "org/id", or "-/id" for a standalone one (never a path). */
export function syncProjectKey(org: string | null, id: string): string {
  return `${org ?? '-'}/${id}`;
}

function parseItem(raw: unknown, device: SyncDevice): Item {
  if (!isObj(raw)) throw new ItemError('item_invalid');
  const { key, kind, project, payload } = raw;
  if (typeof key !== 'string' || key.length > 300 || !key.startsWith(`${device.id}:`)) throw new ItemError('key_invalid');
  if (typeof kind !== 'string' || !(SYNC_KINDS as readonly string[]).includes(kind)) throw new ItemError('kind_invalid');
  if (!isObj(project)) throw new ItemError('project_invalid');
  const org = project.org ?? null;
  const pid = project.id;
  if ((org !== null && (typeof org !== 'string' || !SAFE_ORG.test(org))) || typeof pid !== 'string' || !SAFE_PROJECT.test(pid) || pid.length > 100) {
    throw new ItemError('project_invalid');
  }
  return { key, kind: kind as SyncKind, org, project: pid, payload: shape(payload, SCHEMAS[kind as SyncKind]) };
}

type Status = PushResult['status'];

const nul = (v: unknown) => (v === undefined ? null : (v as string | null));

/** Applies a push for a device. Throws BatchError for a batch that is refused as a whole. */
export function ingestPush(db: Database, home: string, user: Principal, device: SyncDevice, body: unknown, now = Date.now()): PushResult[] {
  if (!isObj(body) || !Array.isArray(body.items)) throw new BatchError('batch_invalid', 'the body must be { "items": [...] }');
  if (body.items.length > MAX_PUSH_ITEMS) throw new BatchError('batch_too_large', `at most ${MAX_PUSH_ITEMS} items in one push`);
  const shared = new Map<string, boolean>();
  const mayPush = (org: string | null, project: string) => {
    const k = syncProjectKey(org, project);
    if (!shared.has(k)) shared.set(k, !!findProjectEntry(org, project, home) && canProject(user, 'request_approval', org, project));
    return shared.get(k)!;
  };
  const at = new Date(now).toISOString();
  const results: PushResult[] = [];
  const counts: Record<string, number> = { applied: 0, duplicate: 0, rejected: 0 };
  db.transaction(() => {
    for (const raw of body.items as unknown[]) {
      const key = isObj(raw) && typeof raw.key === 'string' ? raw.key.slice(0, 300) : '';
      let r: PushResult;
      try {
        const item = parseItem(raw, device);
        if (!mayPush(item.org, item.project)) throw new ItemError('project_not_shared');
        r = { key, status: apply(db, home, user, device, item, at) };
      } catch (e) {
        if (!(e instanceof ItemError)) throw e;
        r = { key, status: 'rejected', code: e.code };
      }
      counts[r.status] = (counts[r.status] ?? 0) + 1;
      results.push(r);
    }
    audit(db, { at, user_id: user.id, device_id: device.id, action: 'sync.push', target_type: 'device', target_id: device.id, detail: counts });
  });
  return results;
}

function apply(db: Database, home: string, user: Principal, device: SyncDevice, item: Item, at: string): Status {
  const p = item.payload;
  const key = syncProjectKey(item.org, item.project);
  switch (item.kind) {
    case 'heavy': {
      const old = readLocks(home, key)[device.id];
      if (old && (p.at as string) <= old.at) return 'duplicate';
      const holder = p.holder as { label: string; session?: string | null; since: string } | null;
      writeLock(home, key, device.id, { user_id: user.id, at: p.at as string, received_at: at, holder: holder && { label: holder.label, session: holder.session ?? null, since: holder.since }, waiting: p.waiting as number });
      return 'applied';
    }
    case 'event': {
      const n = db.run(
        'INSERT INTO events (project, at, type, actor, feature, session, data_json, user_id, device_id, origin_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
        key, p.at as string, p.type as string, nul(p.actor), nul(p.feature), nul(p.session), p.data ? JSON.stringify(p.data) : null, user.id, device.id, p.seq as number,
      );
      return n ? 'applied' : 'duplicate';
    }
    case 'spend': {
      const n = db.run(
        'INSERT INTO ledger_entries (day, at, company, project, agent, usd, input_tokens, output_tokens, source, session, feature, user_id, device_id, origin_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
        p.day as string, p.at as string, item.org ?? '', item.project, p.agent as string, p.usd as number, p.input_tokens as number, p.output_tokens as number,
        p.source as string, nul(p.session), nul(p.feature), user.id, device.id, p.seq as number,
      );
      return n ? 'applied' : 'duplicate';
    }
    case 'session': {
      const old = db.get<{ user_id: string | null; last_at: string; ended_at: string | null }>('SELECT user_id, last_at, ended_at FROM work_sessions WHERE project = ? AND id = ?', key, p.id as string);
      if (old && old.user_id !== user.id) throw new ItemError('conflict_other_user');
      if (old && ((p.last_at as string) < old.last_at || ((p.last_at as string) === old.last_at && (old.ended_at ?? '') === (nul(p.ended_at) ?? '')))) return 'duplicate';
      db.run(
        `INSERT INTO work_sessions (project, id, kind, role, feature, lane, cwd, started_at, last_at, ended_at, ended_reason, user_id, device_id)
         VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project, id) DO UPDATE SET kind = excluded.kind, role = excluded.role, feature = excluded.feature, lane = excluded.lane,
           last_at = excluded.last_at, ended_at = excluded.ended_at, ended_reason = excluded.ended_reason, device_id = excluded.device_id`,
        key, p.id as string, p.kind as string, p.role as string, nul(p.feature), nul(p.lane), p.started_at as string, p.last_at as string, nul(p.ended_at), nul(p.ended_reason), user.id, device.id,
      );
      return 'applied';
    }
    case 'feature': {
      const old = db.get<{ user_id: string | null; updated_at: string; status_json: string }>('SELECT user_id, updated_at, status_json FROM features WHERE project = ? AND slug = ?', key, p.slug as string);
      // A laptop that sends no progress (an older one) leaves the stored progress as it is.
      const kept = old ? (JSON.parse(old.status_json) as { created_at?: string; gates?: unknown; agents?: unknown; origin?: unknown; run?: unknown; text?: unknown }) : {};
      const created = (p.created_at as string | null | undefined) ?? kept.created_at ?? null;
      const status = JSON.stringify({
        slug: p.slug, title: p.title, kind: p.kind ?? 'feature', lane: p.lane ?? 'full', size: p.size ?? 'small', stage: p.stage ?? '', updated_at: p.updated_at,
        ...(created ? { created_at: created } : {}), gates: p.gates ?? kept.gates ?? {}, agents: p.agents ?? kept.agents ?? {},
        ...((p.origin ?? kept.origin) ? { origin: p.origin ?? kept.origin } : {}),
        ...((p.run ?? kept.run) ? { run: p.run ?? kept.run } : {}),
        // A laptop that stopped sharing the text sends null: what the server had is dropped.
        ...((p.text === undefined ? kept.text : p.text) ? { text: p.text === undefined ? kept.text : p.text } : {}),
      });
      if (old && (p.updated_at as string) < old.updated_at) return 'duplicate';
      if (old && old.status_json === status) return 'duplicate';
      db.run(
        `INSERT INTO features (project, slug, status_json, created_at, updated_at, user_id, device_id) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project, slug) DO UPDATE SET status_json = excluded.status_json, updated_at = excluded.updated_at, user_id = excluded.user_id, device_id = excluded.device_id`,
        key, p.slug as string, status, created ?? (p.updated_at as string), p.updated_at as string, user.id, device.id,
      );
      return 'applied';
    }
    case 'approval':
      return applyApproval(db, home, user, device, key, item, at);
  }
}

type ApprovalRow = { user_id: string | null; status: string; source: string | null; decided_by: string | null; decided_at: string | null; title: string; server_decision_json: string | null };

/**
 * An approval from the laptop. A request is stored (or its title refreshed while it is pending). A decision
 * made on the laptop closes the approval here at once. When the server decided it differently in the meantime,
 * the laptop wins (its agents already acted): its decision replaces the server's, the audit log keeps both,
 * and the person who decided on the server gets a notice.
 */
function applyApproval(db: Database, home: string, user: Principal, device: SyncDevice, key: string, item: Item, at: string): Status {
  const p = item.payload;
  const old = db.get<ApprovalRow>('SELECT user_id, status, source, decided_by, decided_at, title, server_decision_json FROM approvals WHERE project = ? AND id = ?', key, p.id as string);
  if (old && old.user_id !== user.id) throw new ItemError('conflict_other_user');
  const data = p.data ? JSON.stringify(p.data) : null;
  if (!old) {
    db.run(
      `INSERT INTO approvals (project, id, kind, title, feature, ref, data_json, requested_by, requested_at, status, source, decided_by, decided_at, user_id, device_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      key, p.id as string, p.kind as string, p.title as string, nul(p.feature), nul(p.ref), data, p.requested_by as string, p.requested_at as string,
      p.status as string, nul(p.source), nul(p.decided_by), nul(p.decided_at), user.id, device.id,
    );
    return 'applied';
  }
  if (p.status === 'pending') {
    // Still pending on the laptop: a decision made here stands (it is on its way down).
    if (old.status !== 'pending' || old.title === p.title) return 'duplicate';
    db.run('UPDATE approvals SET title = ?, device_id = ? WHERE project = ? AND id = ?', p.title as string, device.id, key, p.id as string);
    return 'applied';
  }
  // The same answer (the laptop's own, again, or the server's decision applied there): nothing changes.
  if (old.status === p.status) return 'duplicate';
  if (old.status !== 'pending') {
    // Decided differently on the server: the laptop's decision wins, both are kept.
    const server = { status: old.status, decided_by: old.decided_by, decided_at: old.decided_at };
    db.run(
      'UPDATE approvals SET status = ?, source = ?, decided_by = ?, decided_at = ?, server_decision_json = ?, device_id = ? WHERE project = ? AND id = ?',
      p.status as string, nul(p.source), nul(p.decided_by), nul(p.decided_at), JSON.stringify(server), device.id, key, p.id as string,
    );
    const deciderName = old.decided_by ? (getUser(old.decided_by, home)?.name ?? old.decided_by) : null;
    audit(db, {
      at, user_id: user.id, device_id: device.id, action: 'approval.overridden', target_type: 'approval', target_id: `${key}/${p.id as string}`,
      detail: { server: { ...server, decided_by_name: deciderName }, laptop: { status: p.status, decided_by: nul(p.decided_by), decided_at: nul(p.decided_at), device: device.name, user: user.name } },
      ...(old.decided_by ? { notify_user_id: old.decided_by } : {}),
    });
    return 'applied';
  }
  db.run(
    "UPDATE approvals SET status = ?, source = ?, decided_by = ?, decided_at = ?, device_id = ? WHERE project = ? AND id = ? AND status = 'pending'",
    p.status as string, nul(p.source), nul(p.decided_by), nul(p.decided_at), device.id, key, p.id as string,
  );
  audit(db, { at, user_id: user.id, device_id: device.id, action: p.status === 'withdrawn' ? 'approval.withdrawn_on_laptop' : 'approval.decided_on_laptop', target_type: 'approval', target_id: `${key}/${p.id as string}`, detail: { status: p.status } });
  return 'applied';
}

/** One row of the sync audit log. */
export function audit(
  db: Database,
  e: { at: string; user_id: string | null; device_id: string | null; action: string; target_type: string; target_id: string; detail?: unknown; notify_user_id?: string },
): void {
  db.run(
    'INSERT INTO sync_audit (at, user_id, device_id, action, target_type, target_id, detail_json, notify_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    e.at, e.user_id, e.device_id, e.action, e.target_type, e.target_id, e.detail === undefined ? null : JSON.stringify(e.detail), e.notify_user_id ?? null,
  );
}
