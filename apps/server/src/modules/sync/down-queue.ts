// The server's queue of what goes down to one linked laptop: approval decisions made on the server for an
// approval that laptop raised. Each device reads its own queue in order (seq); the cursor it was given is
// recorded, and the items it has acknowledged are deleted. Also: the synced approvals as the dashboard lists
// and decides them, with the same visibility rule as every page (a member sees only their projects').
import { canProject, findProjectEntry, type Approval, type ApprovalKind, type Database, type DecisionSource, type Principal } from '@deir/core';
import { audit } from './ingest.js';

/** One item of a device's queue, as pull and stream send it. */
export interface DownRow {
  seq: number;
  kind: string;
  project: { org: string | null; id: string };
  payload: Record<string, unknown>;
}

/** Most items in one pull. */
export const MAX_PULL = 500;

type QueueRow = { seq: number; kind: string; project_json: string; payload_json: string };

const toItem = (r: QueueRow): DownRow => ({ seq: r.seq, kind: r.kind, project: JSON.parse(r.project_json) as DownRow['project'], payload: JSON.parse(r.payload_json) as Record<string, unknown> });

/** The device's items after `cursor` (at most `limit`), and records that it has everything up to `cursor`. */
export function pullDown(db: Database, deviceId: string, cursor: number, limit: number, now = Date.now()): { items: DownRow[]; next_cursor: string | null } {
  const n = Math.min(Math.max(1, Math.floor(limit) || 100), MAX_PULL);
  acknowledge(db, deviceId, cursor, now);
  const rows = db.all<QueueRow & Record<string, never>>('SELECT seq, kind, project_json, payload_json FROM sync_down WHERE device_id = ? AND seq > ? ORDER BY seq LIMIT ?', deviceId, cursor, n) as unknown as QueueRow[];
  const items = rows.map(toItem);
  return { items, next_cursor: items.length === n ? String(items[items.length - 1]!.seq) : null };
}

/** Records the device's cursor and deletes what it has acknowledged. */
export function acknowledge(db: Database, deviceId: string, cursor: number, now = Date.now()): void {
  if (!(cursor > 0)) return;
  db.transaction(() => {
    db.run(
      `INSERT INTO sync_cursors (device_id, stream, cursor, updated_at) VALUES (?, 'down', ?, ?)
       ON CONFLICT (device_id, stream) DO UPDATE SET cursor = CASE WHEN excluded.cursor > sync_cursors.cursor THEN excluded.cursor ELSE sync_cursors.cursor END, updated_at = excluded.updated_at`,
      deviceId, cursor, new Date(now).toISOString(),
    );
    cleanDown(db);
  });
}

/**
 * Deletes the down items every device has acknowledged, and those of revoked devices (they will never be
 * read). Returns how many.
 */
export function cleanDown(db: Database): number {
  return (
    db.run("DELETE FROM sync_down WHERE seq <= COALESCE((SELECT cursor FROM sync_cursors c WHERE c.device_id = sync_down.device_id AND c.stream = 'down'), 0)") +
    db.run('DELETE FROM sync_down WHERE device_id IN (SELECT id FROM devices WHERE revoked_at IS NOT NULL)')
  );
}

/** Items after `cursor`, for the stream. */
export function downAfter(db: Database, deviceId: string, cursor: number): DownRow[] {
  return (db.all<QueueRow & Record<string, never>>('SELECT seq, kind, project_json, payload_json FROM sync_down WHERE device_id = ? AND seq > ? ORDER BY seq LIMIT ?', deviceId, cursor, MAX_PULL) as unknown as QueueRow[]).map(toItem);
}

// ---------------------------------------------------------------------------------------------------
// Synced approvals on the server

type SyncedRow = {
  project: string; id: string; kind: string; title: string; feature: string | null; ref: string | null; data_json: string | null;
  requested_by: string; requested_at: string; status: Approval['status']; source: string | null; decided_by: string | null;
  decided_at: string | null; user_id: string; device_id: string; server_decision_json: string | null;
};

/** "org/id" or "-/id" back to its parts. */
export function parseSyncKey(key: string): { org: string | null; id: string } {
  const slash = key.indexOf('/');
  const org = key.slice(0, slash);
  return { org: org === '-' ? null : org, id: key.slice(slash + 1) };
}

/** A synced approval as the Approvals page lists it. */
export interface SyncedApproval extends Approval {
  company: string | null;
  project: string;
  synced: { device_id: string; user_id: string; server_decision?: unknown };
}

function view(r: SyncedRow): SyncedApproval {
  const p = parseSyncKey(r.project);
  return {
    id: r.id,
    kind: r.kind as ApprovalKind,
    title: r.title,
    requested_by: r.requested_by,
    requested_at: r.requested_at,
    status: r.status,
    ...(r.feature ? { feature: r.feature } : {}),
    ...(r.ref ? { ref: r.ref } : {}),
    ...(r.data_json ? { data: JSON.parse(r.data_json) as Record<string, unknown> } : {}),
    ...(r.source ? { source: r.source as DecisionSource } : {}),
    ...(r.decided_by ? { decided_by: r.decided_by } : {}),
    ...(r.decided_at ? { decided_at: r.decided_at } : {}),
    company: p.org,
    project: p.id,
    synced: { device_id: r.device_id, user_id: r.user_id, ...(r.server_decision_json ? { server_decision: JSON.parse(r.server_decision_json) as unknown } : {}) },
  };
}

/** The synced approvals this person may read: of projects on this server they are a member of. */
export function listSyncedApprovals(db: Database, home: string, user: Principal): SyncedApproval[] {
  return (db.all<SyncedRow & Record<string, never>>('SELECT * FROM approvals WHERE device_id IS NOT NULL ORDER BY seq') as unknown as SyncedRow[])
    .filter((r) => {
      const p = parseSyncKey(r.project);
      return !!findProjectEntry(p.org, p.id, home) && canProject(user, 'read', p.org, p.id);
    })
    .map(view);
}

/** The synced approval with this id that this person may read, or undefined. */
export function findSyncedApproval(db: Database, home: string, user: Principal, id: string): SyncedApproval | undefined {
  return listSyncedApprovals(db, home, user).find((a) => a.id === id.toLowerCase());
}

/** The second decider: the approval was decided already (first one wins). */
export class AlreadyDecidedError extends Error {
  constructor(readonly status: string) {
    super(`this approval is already ${status}`);
    this.name = 'AlreadyDecidedError';
  }
}

/**
 * Decides a synced approval on the server: the first decision wins; it goes down to the laptop that raised
 * the approval, which applies it as a decision from the server.
 */
export function decideSynced(db: Database, user: Principal, a: SyncedApproval, decision: 'approved' | 'rejected', now = Date.now()): SyncedApproval {
  const at = new Date(now).toISOString();
  const key = `${a.company ?? '-'}/${a.project}`;
  return db.transaction(() => {
    const changed = db.run(
      "UPDATE approvals SET status = ?, source = 'dashboard', decided_by = ?, decided_at = ? WHERE project = ? AND id = ? AND status = 'pending'",
      decision, user.id, at, key, a.id,
    );
    if (!changed) {
      const now = db.get<{ status: string }>('SELECT status FROM approvals WHERE project = ? AND id = ?', key, a.id);
      throw new AlreadyDecidedError(now?.status ?? 'decided');
    }
    db.run(
      'INSERT INTO sync_down (device_id, kind, project_json, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
      a.synced.device_id, 'approval.decided', JSON.stringify({ org: a.company, id: a.project }),
      JSON.stringify({ approval_id: a.id, decision, decided_by: user.name, decided_at: at }), at,
    );
    audit(db, { at, user_id: user.id, device_id: null, action: 'approval.decided_on_server', target_type: 'approval', target_id: `${key}/${a.id}`, detail: { status: decision } });
    return { ...a, status: decision, source: 'dashboard', decided_by: user.id, decided_at: at };
  });
}

/** A notice for the person who decided on the server: a laptop decided the same approval differently. */
export interface OverrideNotice {
  id: string;
  at: string;
  kind: 'approval.overridden';
  company: string | null;
  project: string;
  project_name: string;
  approval_id: string;
  server_decision: string;
  laptop_decision: string;
  device: string;
  person: string;
  detail: unknown;
}

/** The notices of decisions overridden on a laptop, for the person who decided on the server. */
export function overrideNotices(db: Database, user: Principal, since: string): OverrideNotice[] {
  return db
    .all<{ id: number; at: string; target_id: string; detail_json: string | null }>("SELECT id, at, target_id, detail_json FROM sync_audit WHERE notify_user_id = ? AND action = 'approval.overridden' AND at >= ? ORDER BY at DESC LIMIT 50", user.id, since)
    .map((r) => {
      const slash = r.target_id.lastIndexOf('/');
      const p = parseSyncKey(r.target_id.slice(0, slash));
      const d = (r.detail_json ? JSON.parse(r.detail_json) : {}) as { server?: { status?: string }; laptop?: { status?: string; device?: string; user?: string } };
      return {
        id: `sync-audit-${r.id}`,
        at: r.at,
        kind: 'approval.overridden' as const,
        company: p.org,
        project: p.id,
        project_name: p.id,
        approval_id: r.target_id.slice(slash + 1),
        server_decision: d.server?.status ?? '',
        laptop_decision: d.laptop?.status ?? '',
        device: d.laptop?.device ?? '',
        person: d.laptop?.user ?? '',
        detail: d,
      };
    });
}
