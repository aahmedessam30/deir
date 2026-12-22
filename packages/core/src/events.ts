// Events: an append-only log per project, in DEIR_HOME/deir.db (the CLI, the hooks and the server write the
// same database). It replaced .deir/events.jsonl, which is imported once (see db/legacy-import.ts).
import { homeDb, projectKey, type Database } from './db/database.js';
import { importOnce } from './db/legacy-import.js';
import { deirHome, projectPaths } from './paths.js';
import { nowIso, readJsonl } from './util/fs.js';
import { asRecord, asString, isRecord, optString } from './util/coerce.js';
import type { DeirEvent } from './types.js';

/** Filter for reading events. */
export interface EventFilter {
  feature?: string;
  type?: string;
  actor?: string;
}

/** Storage for events. */
export interface EventStore {
  append(event: Omit<DeirEvent, 'at'> & { at?: string }): DeirEvent;
  list(filter?: EventFilter): DeirEvent[];
}

function toEvent(v: unknown): DeirEvent | null {
  const r = asRecord(v);
  const type = asString(r.type);
  if (!type) return null;
  const e: DeirEvent = { at: asString(r.at), type };
  const actor = optString(r.actor);
  const feature = optString(r.feature);
  if (actor) e.actor = actor;
  if (feature) e.feature = feature;
  const session = optString(r.session);
  if (session) e.session = session;
  if (isRecord(r.data)) e.data = r.data;
  return e;
}

type EventRow = { id: number; at: string; type: string; actor: string | null; feature: string | null; session: string | null; data_json: string | null };

function fromRow(r: EventRow): DeirEvent {
  const e: DeirEvent = { at: r.at, type: r.type };
  if (r.actor) e.actor = r.actor;
  if (r.feature) e.feature = r.feature;
  if (r.session) e.session = r.session;
  if (r.data_json) e.data = JSON.parse(r.data_json) as Record<string, unknown>;
  return e;
}

/**
 * The events of one project, in DEIR_HOME/deir.db. The first time a project's store opens, its old
 * .deir/events.jsonl is imported (once) and moved aside.
 */
export class SqliteEventStore implements EventStore {
  readonly #db: Database;
  readonly #project: string;

  constructor(root: string, home: string = deirHome()) {
    this.#db = homeDb(home);
    this.#project = projectKey(root);
    importOnce(this.#db, 'events', this.#project, projectPaths(root).events, (file) => {
      let n = 0;
      for (const raw of readJsonl(file)) {
        const e = toEvent(raw);
        if (e) {
          this.#insert({ ...e, at: e.at || nowIso() });
          n++;
        }
      }
      return n;
    });
  }

  #insert(e: DeirEvent): number {
    this.#db.run(
      'INSERT INTO events (project, at, type, actor, feature, session, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      this.#project, e.at, e.type, e.actor ?? null, e.feature ?? null, e.session ?? null, e.data ? JSON.stringify(e.data) : null,
    );
    return this.#latestId();
  }

  #latestId(): number {
    return Number(this.#db.get<{ id: number }>('SELECT COALESCE(MAX(id), 0) AS id FROM events WHERE project = ?', this.#project)?.id ?? 0);
  }

  /** Append an event (timestamped now unless `at` is given). */
  append(event: Omit<DeirEvent, 'at'> & { at?: string }): DeirEvent {
    const e = toEvent({ ...event, at: event.at ?? nowIso() });
    if (!e) throw new Error('an event needs a type');
    this.#insert(e);
    return e;
  }

  /** Read events, oldest first, matching the filter. */
  list(filter: EventFilter = {}): DeirEvent[] {
    const where = ['project = ?'];
    const params: string[] = [this.#project];
    if (filter.feature) (where.push('feature = ?'), params.push(filter.feature));
    if (filter.type) (where.push('type = ?'), params.push(filter.type));
    if (filter.actor) (where.push('actor = ?'), params.push(filter.actor));
    return this.#db.all<EventRow & Record<string, never>>(`SELECT * FROM events WHERE ${where.join(' AND ')} ORDER BY id`, ...params).map((r) => fromRow(r as unknown as EventRow));
  }

  /** The cursor of the newest event (0 when there is none), for live tailing. */
  cursor(): number {
    return this.#latestId();
  }

  /** Events after `cursor`, and the new cursor (for live tailing). */
  after(cursor: number): { events: DeirEvent[]; cursor: number } {
    const rows = this.#db.all<EventRow & Record<string, never>>('SELECT * FROM events WHERE project = ? AND id > ? ORDER BY id', this.#project, cursor) as unknown as EventRow[];
    return { events: rows.map(fromRow), cursor: rows.length ? rows[rows.length - 1]!.id : cursor };
  }
}

/** The event store of a project. */
export function eventStore(root: string, home: string = deirHome()): SqliteEventStore {
  return new SqliteEventStore(root, home);
}
