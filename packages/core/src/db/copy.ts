// "deir data connect --copy": copies a SQLite database into an empty Postgres or MySQL one, in one transaction,
// and checks the row counts before it commits. The SQLite file is opened read-only and stays as it is.
import type { SQLInputValue } from 'node:sqlite';
import type { DatabaseAddress } from './choice.js';
import { Database } from './database.js';
import { MIGRATIONS } from './migrations/index.js';
import { openReadOnly } from './sqlite.js';

const BATCH = 200;

/** Copies every table. Returns the rows per table. */
export function copyDatabase(file: string, to: DatabaseAddress): { table: string; rows: number }[] {
  const from = openReadOnly(file);
  let target: Database | undefined;
  try {
    from.exec('BEGIN'); // one moment of the file, whatever is written meanwhile
    const names = (sql: string) => (from.prepare(sql).all() as { name: string }[]).map((r) => r.name);
    const applied = (from.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]).map((r) => r.version);
    if (applied.join() !== MIGRATIONS.map((m) => m.version).join()) throw new Error('the SQLite database is not at this version of Deir: run "deir data status" once, then try again');
    // settings last: the sync triggers do nothing until the server link is there.
    const tables = names("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migrations', 'settings') ORDER BY name").concat('settings');
    const lastIds = from.prepare('SELECT name, seq FROM sqlite_sequence WHERE seq > 0').all() as { name: string; seq: number }[];

    const db = (target = new Database(to));
    const count = (table: string) => Number(db.get(`SELECT COUNT(*) AS n FROM ${table}`)?.n);
    const copied = db.transaction(() => {
      for (const t of tables) if (count(t)) throw new Error(`the ${to.driver} database on ${to.host} is not empty (table ${t}): nothing was copied`);
      const done = tables.map((table) => {
        const columns = names(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`);
        const row = `(${columns.map(() => '?').join(', ')})`;
        let rows = 0;
        let batch: SQLInputValue[][] = [];
        const flush = () => {
          if (batch.length) db.run(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${batch.map(() => row).join(', ')}`, ...batch.flat());
          rows += batch.length;
          batch = [];
        };
        for (const r of from.prepare(`SELECT * FROM ${table}`).iterate() as Iterable<Record<string, SQLInputValue>>) {
          batch.push(columns.map((c) => r[c]!));
          if (batch.length === BATCH) flush();
        }
        flush();
        if (count(table) !== rows) throw new Error(`table ${table}: ${rows} rows in SQLite but ${count(table)} arrived; nothing was copied`);
        return { table, rows };
      });
      // New rows go on after the last id SQLite gave, even one whose row was deleted: sync remembers ids.
      if (db.driver === 'postgres') for (const { name, seq } of lastIds) db.all(`SELECT setval(pg_get_serial_sequence('${name}', '${idColumn(from, name)}'), ${seq}) AS x`);
      return done;
    });
    if (db.driver === 'mysql') for (const { name, seq } of lastIds) db.exec(`ALTER TABLE ${name} AUTO_INCREMENT = ${seq + 1}`);
    return copied;
  } finally {
    target?.close();
    from.close();
  }
}

function idColumn(from: ReturnType<typeof openReadOnly>, table: string): string {
  return (from.prepare(`SELECT name FROM pragma_table_info('${table}') WHERE pk = 1`).get() as { name: string }).name;
}
