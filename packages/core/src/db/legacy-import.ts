// The one-time import of the files that held runtime state before the database. Each store calls importOnce
// when it is opened for a scope (a project's repo root, or a DEIR_HOME): if the old file is there and was not
// imported yet, its rows go in within one transaction, the import is recorded in `imports`, and the file is
// renamed to <name>.migrated-<date> next to where it was. Nothing is deleted and nothing is read twice.
import fs from 'node:fs';
import path from 'node:path';
import type { Database } from './database.js';

/** One recorded import. */
export interface ImportRecord {
  store: string;
  scope: string;
  file: string;
  moved_to: string | null;
  rows: number;
  at: string;
}

const checked = new Set<string>();

/** Where an imported file goes: <file>.migrated-<YYYY-MM-DD>, or -2, -3 ... when that name is taken. */
export function migratedName(file: string, now = new Date()): string {
  const base = `${file}.migrated-${now.toISOString().slice(0, 10)}`;
  let name = base;
  for (let i = 2; fs.existsSync(name); i++) name = `${base}-${i}`;
  return name;
}

/** The import of a store for a scope, when it ran. */
export function importOf(db: Database, store: string, scope: string): ImportRecord | undefined {
  return db.get<ImportRecord & Record<string, never>>('SELECT store, scope, file, moved_to, rows, at FROM imports WHERE store = ? AND scope = ?', store, scope) as ImportRecord | undefined;
}

/** Every import that ran, oldest first. */
export function listImports(db: Database): ImportRecord[] {
  return db.all('SELECT store, scope, file, moved_to, rows, at FROM imports ORDER BY at, store, scope') as unknown as ImportRecord[];
}

/**
 * Imports the old file (or files: a store with one file per item) into the store once. `load` reads the files
 * that exist and inserts their rows (inside the transaction), returning how many. Returns the rows imported
 * now, or null when there was nothing to do.
 */
export function importOnce(db: Database, store: string, scope: string, file: string | string[], load: (files: string) => number): number | null;
export function importOnce(db: Database, store: string, scope: string, files: string[], load: (files: string[]) => number): number | null;
export function importOnce(db: Database, store: string, scope: string, file: string | string[], load: ((f: string) => number) | ((f: string[]) => number)): number | null {
  const key = `${db.id}\u0000${store}\u0000${scope}`;
  if (checked.has(key)) return null;
  const many = Array.isArray(file);
  const files = (many ? file : [file]).filter((f) => fs.existsSync(f));
  if (!files.length) return null;
  const rows = db.transaction(() => {
    if (importOf(db, store, scope)) return null; // another process got there first
    const n = many ? (load as (f: string[]) => number)(files) : (load as (f: string) => number)(files[0]!);
    db.run('INSERT INTO imports (store, scope, file, moved_to, rows, at) VALUES (?, ?, ?, NULL, ?, ?)', store, scope, path.resolve(files[0]!) + (files.length > 1 ? ` (+${files.length - 1})` : ''), n, new Date().toISOString());
    return n;
  });
  checked.add(key);
  if (rows === null) return null;
  const moved: string[] = [];
  for (const f of files) {
    try {
      const to = migratedName(f);
      fs.renameSync(f, to);
      moved.push(to);
    } catch {
      // The rows are in; a file that cannot be moved now (open elsewhere) is left and never read again.
    }
  }
  if (moved.length) db.run('UPDATE imports SET moved_to = ? WHERE store = ? AND scope = ?', moved[0]! + (moved.length > 1 ? ` (+${moved.length - 1})` : ''), store, scope);
  return rows;
}

/** Forgets what this process checked (tests that make a new DEIR_HOME with the same path). */
export function resetImportChecks(): void {
  checked.clear();
}
