// The default driver: Node's built-in SQLite (node:sqlite), one file in DEIR_HOME (or :memory: in tests), with
// WAL mode and foreign keys on.
//
// The CLI, the hooks and the server all write the same file: WAL lets readers run while one writer writes,
// and the busy timeout makes a second writer wait its turn instead of failing. node:sqlite is loaded only when
// a database is opened, so a command that needs none does not pay for it.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { CREATE_MIGRATIONS, RECORD_MIGRATION, type Driver, type Row } from './driver.js';
import type { Migration } from './migrations/index.js';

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

/** A database file that must stay as it is. */
export function openReadOnly(file: string): DatabaseSync {
  return new (loadSqlite().DatabaseSync)(file, { readOnly: true });
}

export class SqliteDriver implements Driver {
  readonly name = 'sqlite';
  readonly #db: DatabaseSync;

  /** Opens (and makes) the database at `file`, or an in-memory one for ':memory:'. */
  constructor(file: string) {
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
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }

  run(sql: string, params: SQLInputValue[]): number {
    return Number(this.#db.prepare(sql).run(...params).changes);
  }

  get(sql: string, params: SQLInputValue[]): Row | undefined {
    return this.#db.prepare(sql).get(...params) as Row | undefined;
  }

  all(sql: string, params: SQLInputValue[]): Row[] {
    return this.#db.prepare(sql).all(...params) as Row[];
  }

  begin(): void {
    this.#db.exec('BEGIN IMMEDIATE');
  }

  commit(): void {
    this.#db.exec('COMMIT');
  }

  rollback(): void {
    this.#db.exec('ROLLBACK');
  }

  appliedMigrations(): number[] {
    this.#db.exec(CREATE_MIGRATIONS);
    return (this.all('SELECT version FROM schema_migrations', []) as { version: number }[]).map((r) => r.version);
  }

  migrating(fn: () => void): void {
    fn();
  }

  applyMigration(m: Migration, at: string): void {
    this.#db.exec(m.sql);
    this.run(RECORD_MIGRATION, [m.version, m.name, at]);
  }

  get isOpen(): boolean {
    return this.#db.isOpen;
  }

  close(): void {
    if (this.#db.isOpen) this.#db.close();
  }
}
