// The laptop's outbox: the rows waiting to go to the linked server. Triggers fill it (see the 0008 migration);
// this module reads the oldest rows, turns them into push items with the allowlisted fields only, marks them
// sent, held or rejected, sends the history once after a link, and deletes old sent rows.
//
// Item keys: "<device id>:<kind>:<local row number>" for append-only kinds (events, spend), and
// "<device id>:<kind>:<org>/<project>/<local id>" for changing ones (sessions, features, approvals).
//
// The heavy lock is files, not rows, so it has no outbox entry: heavyItems reads it and returns what changed.
import { homeDb, projectKey, type Database, type Row } from '../db/database.js';
import { readSetting, writeSetting } from '../db/settings.js';
import { listCompanies } from '../company.js';
import { allProjectRoots, allScopes } from '../project.js';
import { deirHome } from '../paths.js';
import { asRecord, asString } from '../util/coerce.js';
import { heavyStatus } from '../heavy-lock.js';
import { featureFacts } from '../feature-facts.js';
import { loadFeature } from '../features.js';
import { CHANGING_KINDS, heavyPayload, payloadOf, SYNC_EXTRAS, type FeatureExtra, type SyncExtra, type SyncKind } from './allowlist.js';

/** A project as the server knows it: organization (null for a standalone project) and id. Never a path. */
export interface SyncProject {
  org: string | null;
  id: string;
}

/** One item of a push. */
export interface PushItem {
  key: string;
  kind: SyncKind;
  project: SyncProject;
  payload: Record<string, unknown>;
}

/** An outbox row. */
export interface OutboxRow {
  id: number;
  kind: Exclude<SyncKind, 'heavy'>;
  project: string;
  row_key: string;
  status: 'pending' | 'held' | 'sent' | 'rejected';
  attempts: number;
  last_error: string | null;
}

/** Most items in one push, as the server accepts them. */
export const PUSH_BATCH = 500;
/** Most bytes of items in one push: the server takes bodies up to 1 MiB. */
export const PUSH_BYTES = 768 * 1024;
/** Sent rows are kept this long, then deleted. */
export const SENT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const HISTORY = 'sync:history';
const SKIP = 'sync:skip';
const SHARE_TEXT = 'sync:share-text';

const db = (home: string): Database => homeDb(home);
const label = (p: SyncProject) => `${p.org ?? '-'}/${p.id}`;

/** The projects of this laptop by their local key (the repo root), from the registry. */
export function localProjects(home: string = deirHome()): Map<string, SyncProject> {
  const map = new Map<string, SyncProject>();
  for (const { org, entry } of allProjectRoots(home, allScopes(home, listCompanies(home)))) {
    if (entry.local_path) map.set(projectKey(entry.local_path), { org, id: entry.id });
  }
  return map;
}

/** Projects set to "do not sync" on this laptop ("org/id", "-/id" for standalone). */
export function syncSkipped(home: string = deirHome()): Set<string> {
  const v = readSetting(home, SKIP);
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
}

/** Turns sync of one project off ("do not sync") or back on. Turning it on sends its held rows. */
export function setProjectSync(project: SyncProject, on: boolean, home: string = deirHome()): void {
  const skip = syncSkipped(home);
  if (on) skip.delete(label(project));
  else skip.add(label(project));
  writeSetting(home, SKIP, [...skip].sort());
  if (on) db(home).run("UPDATE sync_outbox SET status = 'pending', last_error = NULL WHERE status = 'held'");
}

/** Projects set to share their criteria and plan text with the server ("org/id", "-/id" for standalone). Off by default. */
export function textShared(home: string = deirHome()): Set<string> {
  const v = readSetting(home, SHARE_TEXT);
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
}

/**
 * Turns sharing a project's criteria and plan text with the server on or off. Its features are queued again
 * either way, so the server gets the text, or drops what it had.
 */
export function setProjectTextSharing(project: SyncProject, on: boolean, home: string = deirHome()): void {
  const shared = textShared(home);
  if (on) shared.add(label(project));
  else shared.delete(label(project));
  writeSetting(home, SHARE_TEXT, [...shared].sort());
  const roots = [...localProjects(home)].filter(([, p]) => label(p) === label(project)).map(([root]) => root);
  const at = new Date().toISOString();
  for (const root of roots) {
    db(home).run(
      `INSERT INTO sync_outbox (kind, project, row_key, created_at) SELECT 'feature', f.project, f.slug, ? FROM features f
       WHERE f.project = ? AND f.device_id IS NULL AND NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.kind = 'feature' AND o.project = f.project AND o.row_key = f.slug AND o.status IN ('pending', 'held'))`,
      at, root,
    );
  }
}

/**
 * Which server project a row belongs to, or undefined when it is not shared: the laptop's project must be on
 * the server's list (same organization and id) and not set to "do not sync".
 */
export class ProjectMatcher {
  readonly #local: Map<string, SyncProject>;
  readonly #shared: Set<string>;
  readonly #skip: Set<string>;
  readonly #text: Set<string>;
  /** The extra payload fields the server accepts (see SYNC_EXTRAS); none for a server that names none. */
  readonly extras: ReadonlySet<SyncExtra>;

  constructor(shared: readonly SyncProject[], home: string = deirHome(), accepts: readonly string[] = []) {
    this.#local = localProjects(home);
    this.#shared = new Set(shared.map(label));
    this.#skip = syncSkipped(home);
    this.#text = textShared(home);
    this.extras = new Set(SYNC_EXTRAS.filter((x) => accepts.includes(x)));
  }

  #ok(p: SyncProject): boolean {
    return this.#shared.has(label(p)) && !this.#skip.has(label(p));
  }

  /** The project shares its criteria and plan text with the server. */
  sharesText(p: SyncProject): boolean {
    return this.#text.has(label(p));
  }

  /** The laptop's shared projects, by their local key (the repo root). */
  shared(): [string, SyncProject][] {
    return [...this.#local].filter(([, p]) => this.#ok(p));
  }

  /** The server project of an outbox row's project column. */
  match(kind: OutboxRow['kind'], project: string): SyncProject | undefined {
    if (kind === 'spend') {
      // The ledger names the company and the project id; a standalone project's company is the workspace.
      const slash = project.lastIndexOf('/');
      const company = project.slice(0, slash);
      const id = project.slice(slash + 1);
      const asOrg = { org: company || null, id };
      if (company && this.#ok(asOrg)) return asOrg;
      const standalone = { org: null, id };
      return this.#ok(standalone) ? standalone : undefined;
    }
    const p = this.#local.get(project);
    return p && this.#ok(p) ? p : undefined;
  }
}

function readRow(d: Database, kind: OutboxRow['kind'], project: string, key: string): Row | undefined {
  switch (kind) {
    case 'session':
      return d.get('SELECT * FROM work_sessions WHERE project = ? AND id = ?', project, key);
    case 'feature':
      return d.get('SELECT * FROM features WHERE project = ? AND slug = ?', project, key);
    case 'approval':
      return d.get('SELECT * FROM approvals WHERE project = ? AND id = ?', project, key);
    case 'event':
      return d.get('SELECT * FROM events WHERE id = ?', Number(key));
    case 'spend':
      return d.get('SELECT * FROM ledger_entries WHERE seq = ?', Number(key));
  }
}

/** The key of an item (see the top of this file). */
export function itemKey(deviceId: string, kind: SyncKind, project: SyncProject, rowKey: string): string {
  return CHANGING_KINDS.includes(kind) ? `${deviceId}:${kind}:${label(project)}/${rowKey}` : `${deviceId}:${kind}:${rowKey}`;
}

/** A feature's facts, read from its files (the outbox's project column is the repo root), when the server takes them. */
function featureExtra(root: string, slug: string, project: SyncProject, matcher: ProjectMatcher): FeatureExtra | undefined {
  if (!matcher.extras.has('feature.run') && !matcher.extras.has('feature.text')) return undefined;
  try {
    return { facts: featureFacts({ root }, loadFeature(root, slug)), share_text: matcher.sharesText(project) };
  } catch {
    // The repo is gone from this laptop: the summary fields still go up, with no facts.
    return undefined;
  }
}

/** The next push: up to `limit` items, oldest first, with the outbox ids they came from. */
export interface Batch {
  items: PushItem[];
  ids: number[];
}

/**
 * The oldest pending rows as push items. Rows of a project that is not shared are set aside ("held") and sent
 * when it is; rows whose record is gone are marked sent (there is nothing left to send).
 */
export function nextBatch(home: string, deviceId: string, matcher: ProjectMatcher, limit = PUSH_BATCH): Batch {
  const d = db(home);
  const items: PushItem[] = [];
  const ids: number[] = [];
  let after = 0;
  let bytes = 0;
  let full = false;
  while (items.length < limit) {
    const rows = d.all<OutboxRow & Row>("SELECT * FROM sync_outbox WHERE status = 'pending' AND id > ? ORDER BY id LIMIT ?", after, limit);
    if (!rows.length) break;
    for (const r of rows) {
      after = r.id;
      if (items.length >= limit) break;
      const project = matcher.match(r.kind, r.project);
      if (!project) {
        d.run("UPDATE sync_outbox SET status = 'held', last_error = 'project_not_on_server' WHERE id = ?", r.id);
        continue;
      }
      const row = readRow(d, r.kind, r.project, r.row_key);
      if (!row) {
        d.run("UPDATE sync_outbox SET status = 'sent', sent_at = ? WHERE id = ?", new Date().toISOString(), r.id);
        continue;
      }
      const feature = r.kind === 'feature' ? featureExtra(r.project, r.row_key, project, matcher) : undefined;
      const item: PushItem = { key: itemKey(deviceId, r.kind, project, r.row_key), kind: r.kind, project, payload: payloadOf(r.kind, row, matcher.extras, feature) };
      // A feature with its plan text is large: the rest waits for the next push rather than pass the body limit.
      const size = JSON.stringify(item).length;
      if (items.length && bytes + size > PUSH_BYTES) {
        full = true;
        break;
      }
      bytes += size;
      items.push(item);
      ids.push(r.id);
    }
    if (full) break;
  }
  return { items, ids };
}

const HEAVY = 'sync:heavy';
/** A lock that is held or waited for is sent again this often, so the server can tell it is still so. */
export const HEAVY_RESEND_MS = 60_000;

interface HeavySent {
  device_id: string;
  /** Per project ("org/id"): the state last sent, and when. */
  sent: Record<string, { state: string; at: string }>;
}

function heavySent(home: string, deviceId: string): HeavySent {
  const v = asRecord(readSetting(home, HEAVY));
  return v.device_id === deviceId ? (v as unknown as HeavySent) : { device_id: deviceId, sent: {} };
}

const heavyState = (payload: Record<string, unknown>) => JSON.stringify([payload.holder, payload.waiting]);

/** The heavy locks to send: those of the shared projects that changed, or are in use and were last sent a minute ago. */
export function heavyItems(home: string, deviceId: string, matcher: ProjectMatcher, now = Date.now()): PushItem[] {
  if (!matcher.extras.has('heavy.lock')) return [];
  const { sent } = heavySent(home, deviceId);
  const items: PushItem[] = [];
  for (const [root, project] of matcher.shared()) {
    const payload = heavyPayload(heavyStatus(root, now), new Date(now).toISOString());
    const last = sent[label(project)];
    const busy = payload.holder !== null || payload.waiting !== 0;
    if (last?.state === heavyState(payload) && !(busy && now - Date.parse(last.at) >= HEAVY_RESEND_MS)) continue;
    items.push({ key: itemKey(deviceId, 'heavy', project, 'lock'), kind: 'heavy', project, payload });
  }
  return items;
}

/** Remembers what was sent, once the server answered (a refused state is not sent again until it changes). */
export function recordHeavySent(home: string, deviceId: string, items: readonly PushItem[]): void {
  const { sent } = heavySent(home, deviceId);
  for (const i of items) sent[label(i.project)] = { state: heavyState(i.payload), at: asString(i.payload.at) };
  writeSetting(home, HEAVY, { device_id: deviceId, sent } satisfies HeavySent);
}

/** Puts held rows back in line (the server's project list changed). */
export function releaseHeld(home: string = deirHome()): number {
  return db(home).run("UPDATE sync_outbox SET status = 'pending', last_error = NULL WHERE status = 'held'");
}

/** The server's answer for one item. */
export interface PushResult {
  key: string;
  status: 'applied' | 'duplicate' | 'rejected';
  code?: string;
}

/** Records the answers of a push: applied and duplicate rows are sent, rejected rows keep their reason. */
export function recordResults(home: string, batch: Batch, results: readonly PushResult[], now = Date.now()): { sent: number; rejected: number } {
  const d = db(home);
  const byKey = new Map(results.map((r) => [r.key, r]));
  let sent = 0;
  let rejected = 0;
  d.transaction(() => {
    batch.items.forEach((item, i) => {
      const id = batch.ids[i]!;
      const r = byKey.get(item.key);
      if (!r) {
        d.run('UPDATE sync_outbox SET attempts = attempts + 1 WHERE id = ?', id);
      } else if (r.status === 'rejected') {
        d.run("UPDATE sync_outbox SET status = 'rejected', attempts = attempts + 1, last_error = ? WHERE id = ? AND status = 'pending'", (r.code ?? 'rejected').slice(0, 200), id);
        rejected++;
      } else {
        d.run("UPDATE sync_outbox SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ? AND status = 'pending'", new Date(now).toISOString(), id);
        sent++;
      }
    });
  });
  return { sent, rejected };
}

/** A failed push (network, server error): the rows stay pending, with the reason. Nothing is dropped. */
export function recordFailure(home: string, batch: Batch, error: string): void {
  const d = db(home);
  d.transaction(() => {
    for (const id of batch.ids) d.run('UPDATE sync_outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?', error.slice(0, 200), id);
  });
}

interface History {
  server_id: string;
  linked_at: string;
  event_upto: number;
  spend_upto: number;
}

function readHistory(home: string): History | undefined {
  const r = asRecord(readSetting(home, HISTORY));
  return asString(r.server_id) ? (r as unknown as History) : undefined;
}

const maxOf = (d: Database, sql: string, ...p: (string | number)[]) => Number(d.get<{ n: number | null }>(sql, ...p)?.n ?? 0);

/**
 * After a link: puts the history of this laptop in the outbox once, so it goes up in the same batches. A
 * relink to the same server sends only what it has not had: every session, feature and approval again (the
 * server keeps the newer version) but only the events and spend written since. A link to another server
 * starts the outbox afresh. Returns how many rows were added (0 when this link had its history already).
 */
export function enqueueHistory(home: string, link: { server_id: string; linked_at: string }): number {
  const d = db(home);
  return d.transaction(() => {
    const h = readHistory(home);
    if (h && h.server_id === link.server_id && h.linked_at === link.linked_at) return 0;
    const same = h?.server_id === link.server_id;
    if (!same) d.run('DELETE FROM sync_outbox');
    // Events and spend already in the outbox (sent or not) or covered by an earlier link are not added again.
    // (Rows the triggers added since this link are newer than what was written while unlinked: not counted.)
    const before = (kind: string) => maxOf(d, 'SELECT MAX(CAST(row_key AS INTEGER)) AS n FROM sync_outbox WHERE kind = ? AND created_at < ?', kind, link.linked_at);
    const eventFrom = same ? Math.max(h!.event_upto, before('event')) : 0;
    const spendFrom = same ? Math.max(h!.spend_upto, before('spend')) : 0;
    const notQueued = (kind: string, col: string) => `NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.kind = '${kind}' AND o.row_key = CAST(${col} AS TEXT))`;
    const at = new Date().toISOString();
    let n = 0;
    const add = (sql: string, ...p: (string | number)[]) => (n += d.run(sql, ...p));
    // Rows waiting already are left where they are; changing records are queued once.
    const notWaiting = "NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.kind = ? AND o.project = t.project AND o.row_key = t.k AND o.status IN ('pending', 'held'))";
    add(`INSERT INTO sync_outbox (kind, project, row_key, created_at) SELECT 'session', t.project, t.k, ? FROM (SELECT project, id AS k, started_at FROM work_sessions WHERE device_id IS NULL) t WHERE ${notWaiting} ORDER BY t.started_at`, at, 'session');
    add(`INSERT INTO sync_outbox (kind, project, row_key, created_at) SELECT 'feature', t.project, t.k, ? FROM (SELECT project, slug AS k, created_at FROM features WHERE device_id IS NULL) t WHERE ${notWaiting} ORDER BY t.created_at`, at, 'feature');
    add(`INSERT INTO sync_outbox (kind, project, row_key, created_at) SELECT 'approval', t.project, t.k, ? FROM (SELECT project, id AS k, seq FROM approvals WHERE device_id IS NULL) t WHERE ${notWaiting} ORDER BY t.seq`, at, 'approval');
    add(`INSERT INTO sync_outbox (kind, project, row_key, created_at) SELECT 'event', project, CAST(id AS TEXT), ? FROM events WHERE device_id IS NULL AND id > ? AND ${notQueued('event', 'id')} ORDER BY id`, at, eventFrom);
    add(`INSERT INTO sync_outbox (kind, project, row_key, created_at) SELECT 'spend', company || '/' || project, CAST(seq AS TEXT), ? FROM ledger_entries WHERE device_id IS NULL AND seq > ? AND ${notQueued('spend', 'seq')} ORDER BY seq`, at, spendFrom);
    writeSetting(home, HISTORY, {
      server_id: link.server_id,
      linked_at: link.linked_at,
      event_upto: maxOf(d, 'SELECT MAX(id) AS n FROM events'),
      spend_upto: maxOf(d, 'SELECT MAX(seq) AS n FROM ledger_entries'),
    } satisfies History);
    return n;
  });
}

/** Deletes sent rows older than the keep window (7 days). Returns how many. */
export function pruneOutbox(home: string = deirHome(), now = Date.now()): number {
  const d = db(home);
  const cut = new Date(now - SENT_KEEP_MS).toISOString();
  return d.transaction(() => {
    // The history mark remembers how far the deleted rows went, so a relink does not send them again.
    const h = readHistory(home);
    if (h) {
      const upto = (kind: string) => maxOf(d, "SELECT MAX(CAST(row_key AS INTEGER)) AS n FROM sync_outbox WHERE kind = ? AND status = 'sent' AND sent_at < ?", kind, cut);
      writeSetting(home, HISTORY, { ...h, event_upto: Math.max(h.event_upto, upto('event')), spend_upto: Math.max(h.spend_upto, upto('spend')) });
    }
    return d.run("DELETE FROM sync_outbox WHERE status = 'sent' AND sent_at < ?", cut);
  });
}

/** The outbox as Settings shows it: counts, and the rejected rows with their reason. */
export interface OutboxStatus {
  pending: number;
  held: number;
  sent: number;
  rejected: { kind: OutboxRow['kind']; project: SyncProject | null; reason: string }[];
}

export function outboxStatus(home: string = deirHome()): OutboxStatus {
  const d = db(home);
  const count = (s: string) => Number(d.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox WHERE status = ?', s)?.n ?? 0);
  const local = localProjects(home);
  const rejected = d
    .all<OutboxRow & Row>("SELECT * FROM sync_outbox WHERE status = 'rejected' ORDER BY id DESC LIMIT 50")
    .map((r) => {
      let project: SyncProject | null = local.get(r.project) ?? null;
      if (r.kind === 'spend') {
        const slash = r.project.lastIndexOf('/');
        project = { org: r.project.slice(0, slash) || null, id: r.project.slice(slash + 1) };
      }
      return { kind: r.kind, project, reason: r.last_error ?? 'rejected' };
    });
  return { pending: count('pending'), held: count('held'), sent: count('sent'), rejected };
}
