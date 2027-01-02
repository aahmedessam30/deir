// Approvals: one row per approval in DEIR_HOME/deir.db, keyed by project. Only deir writes them; the
// PreToolUse guard keeps agents away from the database. The old append-only log (.deir/approvals.jsonl, with
// "requested" and "decided" lines folded into approvals) is imported once, the first time a project's
// approvals are read.
import crypto from 'node:crypto';
import { homeDb, projectKey, type Database } from './db/database.js';
import { importOnce } from './db/legacy-import.js';
import { deirHome, projectPaths } from './paths.js';
import { hasFeature, loadFeature } from './features.js';
import { nowIso, readJsonl } from './util/fs.js';
import { asRecord, asString, isRecord, optString } from './util/coerce.js';
import type { Approval, ApprovalKind, Decision, DecisionSource } from './types.js';
import { APPROVAL_KINDS, DECISION_SOURCES } from './types.js';

/** What an agent or deir asks the human to decide. */
export interface ApprovalRequest {
  kind: ApprovalKind;
  title: string;
  feature?: string;
  ref?: string;
  data?: Record<string, unknown>;
  requested_by: string;
}

/** Approval ids look like "ap-3f9c1a", easy to say in chat and hard to confuse with words. */
export const APPROVAL_ID_RE = /\bap-[0-9a-f]{6}\b/gi;

/** The ref of the question whether the project's site or app exists already (type-rules.ts). */
export const EXISTING_REF = 'existing-site';
/** Whether an approval is about the size limits: that question, or one about a file's sizes. Its answer may be changed later, by a person. */
export const aboutLimits = (a: Approval): boolean => a.kind === 'other' && (a.ref === EXISTING_REF || typeof a.data?.sizes === 'string');

/** True for a known approval kind. */
export function isApprovalKind(v: string): v is ApprovalKind {
  return (APPROVAL_KINDS as readonly string[]).includes(v);
}

/** True for a known decision source. */
export function isDecisionSource(v: string): v is DecisionSource {
  return (DECISION_SOURCES as readonly string[]).includes(v);
}

/** Fold the old log's lines into approvals, oldest first (the first valid decision wins). */
export function foldApprovalLog(lines: unknown[]): Approval[] {
  const byId = new Map<string, Approval>();
  for (const raw of lines) {
    const r = asRecord(raw);
    const id = asString(r.id);
    if (!id) continue;
    if (r.type === 'requested') {
      const kind = asString(r.kind);
      if (!isApprovalKind(kind) || byId.has(id)) continue;
      const a: Approval = {
        id,
        kind,
        title: asString(r.title),
        requested_by: asString(r.requested_by, 'unknown'),
        requested_at: asString(r.at),
        status: 'pending',
      };
      const feature = optString(r.feature);
      const ref = optString(r.ref);
      if (feature) a.feature = feature;
      if (ref) a.ref = ref;
      if (isRecord(r.data)) a.data = r.data;
      byId.set(id, a);
    } else if (r.type === 'decided') {
      const a = byId.get(id);
      const source = asString(r.source);
      const decision = asString(r.decision);
      if (!a || a.status !== 'pending' || !isDecisionSource(source)) continue;
      if (decision !== 'approved' && decision !== 'rejected') continue;
      a.status = decision;
      a.source = source;
      a.decided_at = asString(r.at);
      const by = optString(r.by);
      if (by) a.decided_by = by;
      const note = optString(r.note);
      if (note) a.note = note;
    }
  }
  return [...byId.values()];
}

type ApprovalRow = {
  id: string; kind: string; title: string; feature: string | null; ref: string | null; data_json: string | null;
  requested_by: string; requested_at: string; status: Approval['status']; source: string | null;
  decided_by: string | null; decided_at: string | null; note: string | null;
};

function fromRow(r: ApprovalRow): Approval {
  const a: Approval = { id: r.id, kind: r.kind as ApprovalKind, title: r.title, requested_by: r.requested_by, requested_at: r.requested_at, status: r.status };
  if (r.feature) a.feature = r.feature;
  if (r.ref) a.ref = r.ref;
  if (r.data_json) a.data = JSON.parse(r.data_json) as Record<string, unknown>;
  if (r.source) a.source = r.source as DecisionSource;
  if (r.decided_at) a.decided_at = r.decided_at;
  if (r.decided_by) a.decided_by = r.decided_by;
  if (r.note) a.note = r.note;
  return a;
}

function insert(db: Database, project: string, a: Approval): void {
  db.run(
    `INSERT INTO approvals (project, id, kind, title, feature, ref, data_json, requested_by, requested_at, status, source, decided_by, decided_at, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    project, a.id, a.kind, a.title, a.feature ?? null, a.ref ?? null, a.data ? JSON.stringify(a.data) : null, a.requested_by,
    a.requested_at, a.status, a.source ?? null, a.decided_by ?? null, a.decided_at ?? null, a.note ?? null,
  );
}

/** The database and key of a project's approvals, with the old log imported once. */
function scope(root: string, home: string = deirHome()): { db: Database; project: string } {
  const db = homeDb(home);
  const project = projectKey(root);
  importOnce(db, 'approvals', project, projectPaths(root).approvals, (file) => {
    const all = foldApprovalLog(readJsonl(file));
    for (const a of all) insert(db, project, a);
    return all.length;
  });
  return { db, project };
}

/** The approvals of a project, oldest first. */
export function listApprovals(root: string, filter: { status?: Approval['status']; feature?: string } = {}): Approval[] {
  const { db, project } = scope(root);
  const where = ['project = ?'];
  const params: string[] = [project];
  if (filter.status) (where.push('status = ?'), params.push(filter.status));
  if (filter.feature) (where.push('feature = ?'), params.push(filter.feature));
  return (db.all(`SELECT * FROM approvals WHERE ${where.join(' AND ')} ORDER BY seq`, ...params) as unknown as ApprovalRow[]).map(fromRow);
}

/** One approval by id. */
export function getApproval(root: string, id: string): Approval | undefined {
  const { db, project } = scope(root);
  const r = db.get('SELECT * FROM approvals WHERE project = ? AND id = ?', project, id.toLowerCase()) as unknown as ApprovalRow | undefined;
  return r ? fromRow(r) : undefined;
}

/** Ask for an approval. A pending one with the same kind, feature and ref is returned instead of a duplicate. */
export function requestApproval(root: string, req: ApprovalRequest): Approval {
  if (!isApprovalKind(req.kind)) throw new Error(`approval kind must be one of ${APPROVAL_KINDS.join(', ')}`);
  if (!req.title.trim()) throw new Error('an approval needs a title');
  const { db, project } = scope(root);
  return db.transaction(() => {
    const dup = db.get(
      "SELECT * FROM approvals WHERE project = ? AND status = 'pending' AND kind = ? AND COALESCE(feature, '') = ? AND COALESCE(ref, '') = ? ORDER BY seq LIMIT 1",
      project, req.kind, req.feature ?? '', req.ref ?? '',
    ) as unknown as ApprovalRow | undefined;
    if (dup) return fromRow(dup);
    let id = '';
    do id = `ap-${crypto.randomBytes(3).toString('hex')}`;
    while (db.get('SELECT 1 AS x FROM approvals WHERE project = ? AND id = ?', project, id));
    const a: Approval = { id, kind: req.kind, title: req.title, requested_by: req.requested_by, requested_at: nowIso(), status: 'pending' };
    if (req.feature) a.feature = req.feature;
    if (req.ref) a.ref = req.ref;
    if (req.data) a.data = req.data;
    insert(db, project, a);
    return a;
  });
}

/**
 * Record a decision. Low level: use `decide` in decisions.ts, which also applies the effects.
 * `by` is the id of the deciding person. Throws for an unknown id, an approval that is not pending (an answer about the
 * size limits may be changed), or a source other than chat, dashboard, cli or server.
 */
export function appendDecision(root: string, id: string, decision: Decision, source: DecisionSource, note = '', by = ''): Approval {
  if (!isDecisionSource(source)) throw new Error(`decision source must be one of ${DECISION_SOURCES.join(', ')}`);
  const { db, project } = scope(root);
  const a = getApproval(root, id);
  if (!a) throw new Error(`no approval with id ${id}`);
  const changes = aboutLimits(a) && (a.status === 'approved' || a.status === 'rejected') && a.status !== decision;
  if (a.status !== 'pending' && !changes) throw new Error(`approval ${id} is already ${a.status}`);
  const at = nowIso();
  const changed = db.run(
    'UPDATE approvals SET status = ?, source = ?, decided_by = ?, decided_at = ?, note = ? WHERE project = ? AND id = ? AND status = ?',
    decision, source, by || null, at, note || null, project, a.id, a.status,
  );
  if (!changed) throw new Error(`approval ${id} is already ${getApproval(root, id)?.status ?? 'decided'}`);
  const done: Approval = { ...a, status: decision, source, decided_at: at };
  if (by) done.decided_by = by;
  if (note) done.note = note;
  return done;
}

/**
 * Close a pending approval that no longer applies (the item it waits for started again). Not a decision: no
 * source and no decider are recorded, only when it was closed and why. Low level: use `withdraw` in decisions.ts.
 */
export function withdrawApprovalRow(root: string, id: string, note: string): Approval {
  const { db, project } = scope(root);
  const a = getApproval(root, id);
  if (!a) throw new Error(`no approval with id ${id}`);
  const at = nowIso();
  const changed = db.run("UPDATE approvals SET status = 'withdrawn', decided_at = ?, note = ? WHERE project = ? AND id = ? AND status = 'pending'", at, note || null, project, a.id);
  if (!changed) throw new Error(`approval ${id} is already ${getApproval(root, id)?.status ?? 'decided'}`);
  return { ...a, status: 'withdrawn', decided_at: at, ...(note ? { note } : {}) };
}

/**
 * True when the latest approval of this kind (and feature, and ref) is approved. An item that started again (its
 * kind changed) counts only the approvals asked for after that.
 */
export function isApproved(root: string, kind: ApprovalKind, feature?: string, ref?: string): boolean {
  const since = feature !== undefined && hasFeature(root, feature) ? (loadFeature(root, feature).restarted_at ?? '') : '';
  const matching = listApprovals(root).filter(
    (a) => a.kind === kind && (feature === undefined || a.feature === feature) && (ref === undefined || a.ref === ref) && a.requested_at >= since,
  );
  return matching.length > 0 && matching[matching.length - 1]?.status === 'approved';
}

/** One line describing an approval, for chat and the terminal. */
export function describeApproval(a: Approval): string {
  const where = a.feature ? ` for ${a.feature}` : a.ref ? ` (${a.ref})` : '';
  return `${a.id} ${a.kind}${where}: ${a.title} [${a.status}]`;
}
