// The database: one SQLite file in DEIR_HOME by default (sqlite.ts), or a Postgres or MySQL server when one is
// chosen (choice.ts, remote.ts). Stores and repositories are the only code that runs SQL, always with
// parameters, and every call is synchronous. The remote drivers are loaded only when they are chosen.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { databaseChoice, type DatabaseAddress } from './choice.js';
import type { Driver, DriverName, Row } from './driver.js';
import { MIGRATIONS, type Migration } from './migrations/index.js';
import { SqliteDriver } from './sqlite.js';

export type { Row } from './driver.js';

/** The SQLite database file of a DEIR_HOME. */
export function databaseFile(home: string): string {
  return path.join(home, 'deir.db');
}

const open = new Map<string, Database>();
/** Servers that did not answer: asked again after a moment, so a page or a hook with many reads fails once, not slowly each time. */
const down = new Map<string, { until: number; error: unknown }>();
const DOWN_MS = 2000;

/** The database of a DEIR_HOME, opened once per process and shared by every store. */
export function homeDb(home: string): Database {
  const file = path.resolve(databaseFile(home));
  let db = open.get(file);
  if (!db || !db.isOpen) {
    db = openHome(home, file);
    open.set(file, db);
  }
  return db;
}

function openHome(home: string, file: string): Database {
  const choice = databaseChoice(home);
  if (!choice) return new Database(file);
  const failed = down.get(file);
  if (failed && Date.now() < failed.until) throw failed.error;
  try {
    const db = new Database(choice);
    down.delete(file);
    return db;
  } catch (error) {
    down.set(file, { until: Date.now() + DOWN_MS, error });
    throw error;
  }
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
  down.clear();
}

let nextId = 0;

function openDriver(at: string | DatabaseAddress): Driver {
  if (typeof at === 'string') return new SqliteDriver(at);
  return (createRequire(import.meta.url)('./remote.js') as typeof import('./remote.js')).openRemote(at);
}

export class Database {
  readonly #driver: Driver;
  #depth = 0;
  /** Unique per opened database in this process. */
  readonly id = String(++nextId);

  /** Opens a SQLite file (':memory:' for one in memory) or a server's database, and applies the migrations. */
  constructor(at: string | DatabaseAddress, migrations: readonly Migration[] = MIGRATIONS) {
    this.#driver = openDriver(at);
    try {
      migrate(this, migrations);
    } catch (e) {
      if (this.driver !== 'sqlite') this.close();
      throw e;
    }
  }

  get driver(): DriverName {
    return this.#driver.name;
  }

  /** Runs statements with no parameters and no result. */
  exec(sql: string): void {
    this.#driver.exec(sql);
  }

  /** Runs one statement and returns how many rows it changed. */
  run(sql: string, ...params: SQLInputValue[]): number {
    return this.#driver.run(sql, params);
  }

  /** The first row of a query, or undefined. */
  get<T extends Row = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.#driver.get(sql, params) as T | undefined;
  }

  /** Every row of a query. */
  all<T extends Row = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.#driver.all(sql, params) as T[];
  }

  /**
   * Unit of work: runs `fn` in a transaction, committed when it returns and rolled back when it throws.
   * Nested calls join the outer transaction. Whatever the driver, one writer runs at a time.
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
    this.#driver.begin();
    this.#depth = 1;
    try {
      const result = fn();
      this.#driver.commit();
      return result;
    } catch (e) {
      this.#driver.rollback();
      throw e;
    } finally {
      this.#depth = 0;
    }
  }

  /** For migrate() only. */
  get migrator(): Driver {
    return this.#driver;
  }

  get isOpen(): boolean {
    return this.#driver.isOpen;
  }

  close(): void {
    this.#driver.close();
  }
}

/** Applies, in order and each in its own transaction, the migrations the database has not had yet. */
export function migrate(db: Database, migrations: readonly Migration[]): string[] {
  const driver = db.migrator;
  let done = new Set(driver.appliedMigrations());
  migrations.forEach((m, i) => {
    const before = migrations[i - 1];
    if (before && m.version <= before.version) throw new Error(`migration ${m.version} (${m.name}) is out of order`);
  });
  if (migrations.every((m) => done.has(m.version))) return [];
  const applied: string[] = [];
  driver.migrating(() => {
    done = new Set(driver.appliedMigrations()); // another process may have just applied them
    for (const m of migrations) {
      if (done.has(m.version)) continue;
      db.transaction(() => driver.applyMigration(m, new Date().toISOString()));
      applied.push(m.name);
    }
  });
  return applied;
}
