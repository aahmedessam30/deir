// The Postgres and MySQL drivers. The stores are synchronous and the clients (pg, mysql2) are not, so the
// client runs in a worker thread (remote-worker.ts): a call posts its statement there and blocks until the
// answer is in. This file is loaded only when a server is chosen.
//
// Writers take turns, as with SQLite's one write lock: every write takes the same lock first and keeps it to
// the end of its transaction. So a read followed by a write in one transaction never loses another process's
// update, and rows appear in the order of their ids (a reader that asks for "id > last seen" misses none).
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';
import type { SQLInputValue } from 'node:sqlite';
import type { DatabaseAddress } from './choice.js';
import { translateMigration, translateQuery, type RemoteName, type Translated } from './dialect.js';
import { CREATE_MIGRATIONS, RECORD_MIGRATION, type Driver, type Row } from './driver.js';
import type { Migration } from './migrations/index.js';
import type { Answer, Request, WorkerInput } from './remote-worker.js';

/** Longest wait for one answer. The worker gives up well before (connecting: 4 s, a lock: 5 s, a statement: 30 s). */
const ANSWER_MS = 45_000;

const TITLES: Record<RemoteName, string> = { postgres: 'Postgres', mysql: 'MySQL' };

/** An error of the server, with its code (Postgres's SQLSTATE, MySQL's error number). */
export class RemoteDatabaseError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'RemoteDatabaseError';
  }
}

interface Link {
  worker: Worker;
  port: MessagePort;
  signal: Int32Array;
}

const live = new Set<RemoteDriver>();
let atExit = false;

abstract class RemoteDriver implements Driver {
  abstract readonly name: RemoteName;
  readonly #address: DatabaseAddress;
  readonly #translated = new Map<string, Translated>();
  #link: Link | undefined;
  #nextId = 0;
  #inTransaction = false;
  #closed = false;

  constructor(address: DatabaseAddress) {
    this.#address = address;
    live.add(this);
    if (!atExit) {
      atExit = true;
      // Says goodbye to the server, so it does not log a dropped connection for every hook.
      process.on('exit', () => live.forEach((d) => d.close()));
    }
  }

  get isOpen(): boolean {
    return !this.#closed;
  }

  #start(): Link {
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const workerData: WorkerInput = { port: port2, signal, address: this.#address };
    const worker = new Worker(new URL('./remote-worker.js', import.meta.url), { workerData, transferList: [port2], execArgv: [], stdout: true, stderr: true });
    // A worker that fails is found out by the call that waits for it.
    worker.on('error', () => undefined);
    worker.unref();
    port1.unref();
    return { worker, port: port1, signal };
  }

  protected ask(request: Omit<Request, 'id' | 'tx'>, wait = ANSWER_MS): Answer {
    if (this.#closed) throw new Error('the database is closed');
    const { worker, port, signal } = (this.#link ??= this.#start());
    const id = ++this.#nextId;
    port.postMessage({ ...request, id, tx: this.#inTransaction } satisfies Request);
    const deadline = Date.now() + wait;
    for (;;) {
      const seen = Atomics.load(signal, 0);
      const got = receiveMessageOnPort(port) as { message: Answer } | undefined;
      if (got?.message.id === id) {
        const { error } = got.message;
        if (error) throw new RemoteDatabaseError(error.message, error.code);
        return got.message;
      }
      if (got) continue;
      if (Atomics.wait(signal, 0, seen, Math.max(0, deadline - Date.now())) === 'timed-out') {
        // The connection may be in any state: the next call starts a new one.
        this.#link = undefined;
        void worker.terminate();
        throw new RemoteDatabaseError(`the ${TITLES[this.name]} database on ${this.#address.host} did not answer in ${Math.round(wait / 1000)} s`, 'timeout');
      }
    }
  }

  #sql(sql: string): Translated {
    let t = this.#translated.get(sql);
    if (!t) this.#translated.set(sql, (t = translateQuery(sql, this.name)));
    return t;
  }

  exec(sql: string): void {
    this.ask({ op: 'exec', sql: this.#sql(sql).sql });
  }

  run(sql: string, params: SQLInputValue[]): number {
    const t = this.#sql(sql);
    const changes = this.ask({ op: 'write', sql: t.sql, params }).changes ?? 0;
    return t.upsert ? Math.min(changes, 1) : changes;
  }

  all(sql: string, params: SQLInputValue[]): Row[] {
    const { fields = [], rows = [] } = this.ask({ op: 'read', sql: this.#sql(sql).sql, params });
    // Rows without a prototype, as node:sqlite makes them.
    return rows.map((values) => {
      const row = Object.create(null) as Row;
      fields.forEach((f, i) => (row[f] = values[i]!));
      return row;
    });
  }

  get(sql: string, params: SQLInputValue[]): Row | undefined {
    return this.all(sql, params)[0];
  }

  begin(): void {
    this.ask({ op: 'begin' });
    this.#inTransaction = true;
  }

  commit(): void {
    this.ask({ op: 'commit' });
    this.#inTransaction = false;
  }

  rollback(): void {
    this.#inTransaction = false;
    try {
      this.ask({ op: 'rollback' });
    } catch {
      // The connection is gone, and the server rolled back with it: the first error is the one to report.
    }
  }

  protected abstract readonly noTable: string;

  appliedMigrations(): number[] {
    const sql = 'SELECT version FROM schema_migrations';
    try {
      return this.all(sql, []).map((r) => Number(r.version));
    } catch (e) {
      if (!(e instanceof RemoteDatabaseError) || e.code !== this.noTable) throw e;
    }
    this.migrating(() => {
      for (const s of translateMigration({ version: 0, name: 'schema_migrations', sql: CREATE_MIGRATIONS }, this.name)) this.ask({ op: 'exec', sql: s });
    });
    return this.all(sql, []).map((r) => Number(r.version));
  }

  abstract migrating(fn: () => void): void;

  applyMigration(m: Migration, at: string): void {
    for (const sql of translateMigration(m, this.name)) this.applyStatement(sql);
    this.run(RECORD_MIGRATION, [m.version, m.name, at]);
  }

  protected applyStatement(sql: string): void {
    this.ask({ op: 'exec', sql });
  }

  close(): void {
    if (this.#closed) return;
    live.delete(this);
    const link = this.#link;
    try {
      if (link) this.ask({ op: 'close' }, 300);
    } catch {
      // it goes either way
    }
    this.#closed = true;
    this.#link = undefined;
    if (link) void link.worker.terminate();
  }
}

export class PostgresDriver extends RemoteDriver {
  readonly name = 'postgres';
  protected readonly noTable = '42P01';

  migrating(fn: () => void): void {
    this.all('SELECT CAST(pg_advisory_lock(7431002) AS TEXT) AS x', []);
    try {
      fn();
    } finally {
      this.all('SELECT pg_advisory_unlock(7431002) AS x', []);
    }
  }
}

/** Table exists, column exists, index exists, trigger exists. */
const ALREADY = new Set(['1050', '1060', '1061', '1359']);

export class MysqlDriver extends RemoteDriver {
  readonly name = 'mysql';
  protected readonly noTable = '1146';

  migrating(fn: () => void): void {
    const name = "CONCAT('deir:', MD5(DATABASE()))"; // MySQL's named locks are shared by the whole server
    if (this.get(`SELECT GET_LOCK(${name}, 30) AS x`, [])?.x !== 1) throw new Error('another Deir process is still setting up this database; try again');
    try {
      fn();
    } finally {
      this.all(`SELECT RELEASE_LOCK(${name}) AS x`, []);
    }
  }

  /** MySQL commits every schema change at once, so a migration cut short leaves its first statements in: they are skipped when it runs again. */
  protected override applyStatement(sql: string): void {
    try {
      super.applyStatement(sql);
    } catch (e) {
      if (e instanceof RemoteDatabaseError && e.code === '1419') {
        throw new Error('MySQL does not let this user create triggers while binary logging is on: start the server with --log-bin-trust-function-creators=1 (see docs/database.md)');
      }
      if (!(e instanceof RemoteDatabaseError) || !ALREADY.has(e.code)) throw e;
    }
  }
}

export function openRemote(address: DatabaseAddress): Driver {
  return address.driver === 'postgres' ? new PostgresDriver(address) : new MysqlDriver(address);
}
