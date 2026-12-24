// The worker thread behind the Postgres and MySQL drivers (remote.ts): it holds the one connection, runs one
// statement at a time and wakes the waiting thread with the answer. While idle its event loop notices a
// connection that dropped, and the next statement opens a new one.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { workerData, type MessagePort } from 'node:worker_threads';
import type { DatabaseAddress } from './choice.js';

export interface WorkerInput {
  port: MessagePort;
  signal: Int32Array;
  address: DatabaseAddress;
}

export interface Request {
  id: number;
  op: 'read' | 'write' | 'exec' | 'begin' | 'commit' | 'rollback' | 'close';
  /** Sent inside a transaction: it must run on the connection that began it, never on a new one. */
  tx: boolean;
  sql?: string;
  params?: unknown[];
}

export interface Answer {
  id: number;
  fields?: string[];
  rows?: (string | number | null)[][];
  changes?: number;
  error?: { message: string; code: string };
}

type Result = Omit<Answer, 'id' | 'error'>;

/** One open connection. */
interface Connection {
  query(sql: string, params?: unknown[]): Promise<Result>;
  begin(): Promise<unknown>;
  commit(): Promise<unknown>;
  end(): Promise<unknown>;
  destroy(): void;
}

const CONNECT_MS = 4000;
const LOCK_MS = 5000;
const STATEMENT_MS = 30_000;
/** After a failed connection the next tries fail at once for this long. */
const RETRY_MS = 2000;

const { port, signal, address } = workerData as WorkerInput;
const require = createRequire(import.meta.url);
const title = address.driver === 'postgres' ? 'Postgres' : 'MySQL';

class Failure extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

let connection: Connection | undefined;
let inTransaction = false;
let refused: { until: number; error: Failure } | undefined;

function forget(c: Connection | undefined): void {
  if (c && c === connection) connection = undefined;
  if (!connection) inTransaction = false;
}

function drop(c: Connection | undefined): void {
  forget(c);
  c?.destroy();
}

function load(name: string): unknown {
  try {
    return require(name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') throw new Failure(`the ${title} client is not installed: npm install -g ${name}`, 'no_client');
    throw e;
  }
}

const tls = () => address.tls && { rejectUnauthorized: address.tls.verify, ...(address.tls.ca ? { ca: fs.readFileSync(address.tls.ca, 'utf8') } : {}) };

// The parts of pg used here.
interface PgResult { command: string; rowCount: number | null; rows: (string | number | null)[][]; fields: { name: string }[] }
interface PgClient {
  connect(): Promise<unknown>;
  query(q: string | { text: string; values?: unknown[]; rowMode: 'array' }): Promise<PgResult>;
  end(): Promise<unknown>;
  on(event: string, fn: () => void): void;
  connection: { stream: { destroy(): void } };
}

/** The numbers of Postgres as numbers, true and false as 1 and 0; everything else is text. */
const pgType = (oid: number) => {
  if ([20, 21, 23, 26, 700, 701, 1700].includes(oid)) return Number;
  return oid === 16 ? (v: string) => (v === 't' ? 1 : 0) : (v: string) => v;
};

async function connectPostgres(): Promise<Connection> {
  const { Client } = load('pg') as { Client: new (options: object) => PgClient };
  const client = new Client({
    host: address.host, port: address.port, user: address.user, password: address.password, database: address.database, ssl: tls() ?? false,
    application_name: 'deir', keepAlive: true, connectionTimeoutMillis: CONNECT_MS,
    lock_timeout: LOCK_MS, statement_timeout: STATEMENT_MS, idle_in_transaction_session_timeout: 60_000,
    types: { getTypeParser: pgType },
  });
  const c: Connection = {
    async query(sql, params) {
      // Postgres's text cannot hold a zero character.
      const values = params?.map((v) => (typeof v === 'string' && v.includes('\0') ? v.replaceAll('\0', '\uFFFD') : v));
      const r = await client.query(values ? { text: sql, values, rowMode: 'array' } : sql);
      return { fields: r.fields?.map((f) => f.name), rows: values ? r.rows : [], changes: r.rowCount ?? 0 };
    },
    begin: () => client.query('BEGIN; SELECT pg_advisory_xact_lock(7431001)'),
    async commit() {
      // Postgres answers a COMMIT after a failed statement with a rollback, and no error.
      if ((await client.query('COMMIT')).command === 'ROLLBACK') throw new Failure('the transaction was rolled back: a statement in it had failed', 'rolled_back');
    },
    end: () => client.end(),
    destroy: () => client.connection.stream.destroy(),
  };
  client.on('error', () => drop(c));
  client.on('end', () => drop(c));
  try {
    await client.connect();
  } catch (e) {
    c.destroy();
    throw e;
  }
  return c;
}

// The parts of mysql2 used here.
interface MysqlConnection {
  query(sql: string, params: unknown[], done: (e: Error | null, rows: unknown, fields?: { name: string }[]) => void): void;
  connect(done: (e: Error | null) => void): void;
  end(done: () => void): void;
  destroy(): void;
  on(event: string, fn: () => void): void;
}

/** On this machine nobody sits between Deir and the server, so its key may be asked for without TLS. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

async function connectMysql(): Promise<Connection> {
  const { createConnection } = load('mysql2') as { createConnection(options: object): MysqlConnection };
  const client = createConnection({
    host: address.host, port: address.port, user: address.user, password: address.password, database: address.database, ...(address.tls ? { ssl: tls() } : {}),
    connectTimeout: CONNECT_MS, enableKeepAlive: true, rowsAsArray: true, decimalNumbers: true, charset: 'utf8mb4',
    allowPublicKeyRetrieval: LOOPBACK.has(address.host),
  });
  const query = (sql: string, params: unknown[] = []) =>
    new Promise<Result>((resolve, reject) => {
      client.query(sql, params, (e, rows, fields) => {
        if (e) reject(e);
        else if (Array.isArray(rows)) resolve({ fields: fields?.map((f) => f.name) ?? [], rows: rows as Answer['rows'] });
        else resolve({ changes: (rows as { affectedRows: number }).affectedRows });
      });
    });
  const c: Connection = {
    query,
    async begin() {
      await query('START TRANSACTION');
      // The write lock: the row of the first migration, which every Deir database has.
      await query('SELECT version FROM schema_migrations WHERE version = 1 FOR UPDATE');
    },
    commit: () => query('COMMIT'),
    end: () => new Promise<void>((resolve) => client.end(() => resolve())),
    destroy: () => client.destroy(),
  };
  // Not destroyed here: mysql2 then never fails the statement that is waiting for its answer.
  client.on('error', () => forget(c));
  client.on('end', () => forget(c));
  try {
    await new Promise<void>((resolve, reject) => client.connect((e) => (e ? reject(e) : resolve())));
    // Text compares by its characters (case counts), || joins text, a value that does not fit is an error, and a
    // read after the write lock sees what the last writer committed.
    await query(
      `SET SESSION collation_connection = 'utf8mb4_0900_bin', sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION,PIPES_AS_CONCAT', transaction_isolation = 'READ-COMMITTED',
       innodb_lock_wait_timeout = ${LOCK_MS / 1000}, lock_wait_timeout = ${STATEMENT_MS / 1000}, max_execution_time = ${STATEMENT_MS}`,
    );
  } catch (e) {
    c.destroy();
    throw e;
  }
  return c;
}

interface ServerError { code?: string; errno?: number; message?: string; fatal?: boolean }

/** Postgres's SQLSTATE, MySQL's error number, or the system's code. */
const codeOf = (e: ServerError): string => (address.driver === 'mysql' && e.errno && e.errno > 0 ? String(e.errno) : (e.code ?? ''));

const REASONS: Record<string, string> = {
  PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED: 'without TLS the password could be read on the way: add ?sslmode=require to the address (see docs/database.md)',
  ECONNREFUSED: 'the connection was refused (is the server running?)',
  ENOTFOUND: 'the host was not found',
  EAI_AGAIN: 'the host was not found',
  ETIMEDOUT: `no answer in ${CONNECT_MS / 1000} s`,
  '28P01': 'the server refused the user name or the password',
  '28000': 'the server refused the user name or the password',
  '1045': 'the server refused the user name or the password',
  '3D000': 'there is no database with that name on the server',
  '1049': 'there is no database with that name on the server',
};

/** One line, without the password. */
function plain(e: ServerError): string {
  const line = (e.message ?? '').split('\n')[0]!;
  return address.password ? line.replaceAll(address.password, '***') : line;
}

async function connected(): Promise<Connection> {
  if (connection) return connection;
  if (refused && Date.now() < refused.until) throw refused.error;
  try {
    connection = await (address.driver === 'postgres' ? connectPostgres() : connectMysql());
    refused = undefined;
    return connection;
  } catch (e) {
    const code = codeOf(e as ServerError);
    const reason = REASONS[code] ?? (/timeout/i.test((e as Error).message) ? REASONS.ETIMEDOUT! : plain(e as ServerError));
    const error = e instanceof Failure ? e : new Failure(`cannot open the ${title} database on ${address.host}: ${reason}`, code || 'connect');
    refused = { until: Date.now() + RETRY_MS, error };
    throw error;
  }
}

/** True when the connection is gone, rather than the statement refused. */
function lost(e: ServerError): boolean {
  return !!e.fatal || /^(?:08|57P0)|^(?:ECONN|EPIPE|ETIMEDOUT|PROTOCOL_)/.test(e.code ?? '') || /connection (?:terminated|is closed)|not queryable|closed state/i.test(e.message ?? '');
}

const quietly = (p: Promise<unknown>) => p.catch(() => undefined);

async function run(r: Request, c: Connection, step: { committing: boolean }): Promise<Result> {
  if (r.op === 'begin') {
    try {
      await c.begin();
    } catch (e) {
      await quietly(c.query('ROLLBACK'));
      throw e;
    }
    inTransaction = true;
    return {};
  }
  if (r.op === 'write' && !r.tx) {
    // A write of its own takes the same lock as a transaction.
    try {
      await c.begin();
      const done = await c.query(r.sql!, r.params);
      step.committing = true;
      await c.commit();
      return done;
    } catch (e) {
      if (!lost(e as ServerError)) await quietly(c.query('ROLLBACK'));
      throw e;
    }
  }
  return r.op === 'exec' ? c.query(r.sql!) : c.query(r.sql!, r.params ?? []);
}

async function handle(r: Request): Promise<Result> {
  if (r.op === 'close') {
    if (connection) await quietly(connection.end());
    return {};
  }
  if (r.tx) {
    if (!connection || !inTransaction) throw new Failure(`the connection to the ${title} database on ${address.host} was lost; nothing of this change was saved`, 'lost');
    if (r.op === 'commit') {
      inTransaction = false;
      await connection.commit();
      return {};
    }
    return run(r, connection, { committing: false });
  }
  if (r.op === 'rollback') {
    inTransaction = false;
    if (connection) await connection.query('ROLLBACK');
    return {};
  }
  for (let again = true; ; again = false) {
    const c = await connected();
    const step = { committing: false };
    try {
      return await run(r, c, step);
    } catch (e) {
      if (!lost(e as ServerError)) throw e;
      drop(c);
      // Dropped before anything was committed: once more on a new connection. After that, nobody knows.
      if (!again || step.committing || r.op === 'exec') throw e;
    }
  }
}

port.on('message', (r: Request) => {
  void handle(r)
    .catch((e: unknown): Omit<Answer, 'id'> => {
      if (e instanceof Failure) return { error: { message: e.message, code: e.code } };
      const err = e as ServerError;
      if (lost(err)) {
        drop(connection);
        return { error: { message: `the connection to the ${title} database on ${address.host} was lost`, code: 'lost' } };
      }
      const code = codeOf(err);
      const message = code === '55P03' || code === '1205' ? `the ${title} database is busy: another writer held it for ${LOCK_MS / 1000} s` : `${title}: ${plain(err)}`;
      return { error: { message, code } };
    })
    .then((answer) => {
      port.postMessage({ ...answer, id: r.id } satisfies Answer);
      Atomics.add(signal, 0, 1);
      Atomics.notify(signal, 0);
    });
});
