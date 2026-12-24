// What a database driver does for the stores: SqliteDriver (sqlite.ts), PostgresDriver and MysqlDriver
// (remote.ts). The stores write one SQL (SQLite's, with ? placeholders and ON CONFLICT upserts) and see the
// same rows whichever driver runs it.
import type { SQLInputValue } from 'node:sqlite';
import type { Migration } from './migrations/index.js';

export type DriverName = 'sqlite' | 'postgres' | 'mysql';

/** One row as SQLite returns it: text, numbers and null. */
export type Row = Record<string, SQLInputValue>;

export interface Driver {
  readonly name: DriverName;
  readonly isOpen: boolean;
  /** Runs statements with no parameters and no result. */
  exec(sql: string): void;
  /** Runs one statement that writes, and returns how many rows it changed. */
  run(sql: string, params: SQLInputValue[]): number;
  all(sql: string, params: SQLInputValue[]): Row[];
  get(sql: string, params: SQLInputValue[]): Row | undefined;
  /** Starts a transaction as the only writer: another writer waits until this one ends. */
  begin(): void;
  commit(): void;
  rollback(): void;
  /** Versions already applied; makes the schema_migrations table when it is not there. */
  appliedMigrations(): number[];
  /** Runs `fn` while no other process migrates this database. */
  migrating(fn: () => void): void;
  /** Applies one migration, all of it or none (MySQL: see MysqlDriver). */
  applyMigration(m: Migration, at: string): void;
  close(): void;
}

export const CREATE_MIGRATIONS = 'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)';
export const RECORD_MIGRATION = 'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)';
