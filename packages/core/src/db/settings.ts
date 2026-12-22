// Small documents kept whole in the `settings` table (key -> JSON): the preferences, the skill proposals.
// Each key can name the old file it replaced, imported once the first time the key is read.
import { readJson } from '../util/fs.js';
import { homeDb, type Database } from './database.js';
import { importOnce } from './legacy-import.js';

function db(home: string, key: string, legacyFile?: string): Database {
  const d = homeDb(home);
  if (legacyFile) {
    importOnce(d, `settings:${key}`, 'home', legacyFile, (file) => {
      const value = readJson(file, null);
      if (value === null) return 0;
      put(d, key, value);
      return 1;
    });
  }
  return d;
}

function put(d: Database, key: string, value: unknown): void {
  d.run(
    'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
    key, JSON.stringify(value), new Date().toISOString(),
  );
}

/** The value stored under `key`, or undefined. */
export function readSetting(home: string, key: string, legacyFile?: string): unknown {
  const row = db(home, key, legacyFile).get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', key);
  return row ? (JSON.parse(row.value_json) as unknown) : undefined;
}

/** Store `value` under `key`. */
export function writeSetting(home: string, key: string, value: unknown, legacyFile?: string): void {
  put(db(home, key, legacyFile), key, value);
}
