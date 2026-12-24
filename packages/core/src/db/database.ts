// The database: Node's built-in SQLite (node:sqlite), one file in DEIR_HOME (or :memory: in tests).
// WAL mode and foreign keys on. Stores and repositories are the only code that runs SQL, always with parameters.
//
// The CLI, the hooks and the server all write the same file: WAL lets readers run while one writer writes,
// and the busy timeout makes a second writer wait its turn instead of failing. node:sqlite is loaded only when
// a database is opened, so a command that needs none does not pay for it.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations/index.js';

let sqlite: typeof import('node:sqlite') | undefined;

/**
 * node:sqlite, loaded on first use. Node may print "SQLite is an experimental feature" once on load; that line
 * would land in every hook's stderr, so only that one warning is dropped.
 */
function loadSqlite(): typeof import('node:sqlite') {
  if (sqlite) return sqlite;
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === 'string' ? warning : warning.message;
    if (/SQLite/i.test(text)) return;
    (emit as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
  return sqlite;
}

/** One row as SQLite returns it. */
export type Row = Record<string, SQLInputValue>;

/** The database file of a DEIR_HOME. */
export function databaseFile(home: string): string {
  return path.join(home, 'deir.db');
}

const open = new Map<string, Database>();

/** The database of a DEIR_HOME, opened once per process and shared by every store. */
export function homeDb(home: string): Database {
  const file = path.resolve(databaseFile(home));
  let db = open.get(file);
  if (!db || !db.isOpen) {
    db = new Database(file);
    open.set(file, db);
  }
  return db;
}

/** The key of a project in the database: its repo root, absolute, forward slashes (lower case on Windows). */
export function projectKey(root: string): string {
  let p = path.resolve(root);
  try {
    p = fs.realpathSync.native(p);
  } catch {
    // a root that is gone keeps its resolved path
  }
  p = p.replace(/\\/g, '/');
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/** Closes every database homeDb opened (tests, and a service that stops). */
export function closeHomeDbs(): void {
  for (const db of open.values()) db.close();
  open.clear();
}

let nextId = 0;

export class Database {
  readonly #db: DatabaseSync;
  #depth = 0;
  /** Unique per opened database in this process. */
  readonly id = String(++nextId);

  /** Opens (and makes) the database at `file`, or an in-memory one for ':memory:', and applies the migrations. */
  constructor(file: string, migrations: readonly Migration[] = MIGRATIONS) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.#db = new (loadSqlite().DatabaseSync)(file);
    // It holds password hashes and session hashes: private to the owner of the process (POSIX modes).
    if (file !== ':memory:') {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        // some file systems (Windows, network shares) ignore modes
      }
    }
    if (file !== ':memory:') this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec('PRAGMA foreign_keys = ON');
    this.#db.exec('PRAGMA busy_timeout = 5000');
    migrate(this, migrations);
  }

  /** Runs statements with no parameters and no result (migrations). */
  exec(sql: string): void {
    this.#db.exec(sql);
  }

  /** Runs one statement and returns how many rows it changed. */
  run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.#db.prepare(sql).run(...params).changes);
  }

  /** The first row of a query, or undefined. */
  get<T extends Row = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.#db.prepare(sql).get(...params) as T | undefined;
  }

  /** Every row of a query. */
  all<T extends Row = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.#db.prepare(sql).all(...params) as T[];
  }

  /**
   * Unit of work: runs `fn` in a transaction, committed when it returns and rolled back when it throws.
   * Nested calls join the outer transaction.
   */
  transaction<T>(fn: () => T): T {
    if (this.#depth > 0) {
      this.#depth++;
      try {
        return fn();
      } finally {
        this.#depth--;
      }
    }
    this.#db.exec('BEGIN IMMEDIATE');
    this.#depth = 1;
    try {
      const result = fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    } finally {
      this.#depth = 0;
    }
  }

  get isOpen(): boolean {
    return this.#db.isOpen;
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }
}

/** Applies, in order and each in its own transaction, the migrations the database has not had yet. */
export function migrate(db: Database, migrations: readonly Migration[]): string[] {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  migrations.forEach((m, i) => {
    const before = migrations[i - 1];
    if (before && m.version <= before.version) throw new Error(`migration ${m.version} (${m.name}) is out of order`);
  });
  const done = new Set(db.all<{ version: number }>('SELECT version FROM schema_migrations').map((r) => r.version));
  const applied: string[] = [];
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)', m.version, m.name, new Date().toISOString());
    });
    applied.push(m.name);
  }
  return applied;
}
