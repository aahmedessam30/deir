// Test databases on a real server. DEIR_TEST_POSTGRES_URL and DEIR_TEST_MYSQL_URL name servers whose user may
// create databases; each test gets a new one, dropped after it. DEIR_TEST_DATABASE=postgres|mysql makes every
// sandbox() use such a database, so the whole suite runs on that server. Without them, everything is SQLite.
import crypto from 'node:crypto';
import { Database, parseDatabaseUrl, type DriverName } from '@deir/core';

type Server = Exclude<DriverName, 'sqlite'>;

const URLS: Record<Server, string | undefined> = { postgres: process.env.DEIR_TEST_POSTGRES_URL, mysql: process.env.DEIR_TEST_MYSQL_URL };

/** The servers this run may use. */
export const SERVERS = (Object.keys(URLS) as Server[]).filter((s) => URLS[s]);

/** The server under every sandbox, when the suite runs on one. */
export const SUITE_SERVER = (process.env.DEIR_TEST_DATABASE || undefined) as Server | undefined;
if (SUITE_SERVER && !URLS[SUITE_SERVER]) throw new Error(`DEIR_TEST_DATABASE=${SUITE_SERVER} needs DEIR_TEST_${SUITE_SERVER.toUpperCase()}_URL`);

const admins = new Map<Server, Database>();

function admin(server: Server): Database {
  let db = admins.get(server);
  if (!db?.isOpen) admins.set(server, (db = new Database(parseDatabaseUrl(URLS[server]!), [])));
  return db;
}

/** A new, empty database: its address, and how to drop it. */
export function newDatabase(server: Server): { url: string; name: string; drop(): void } {
  const name = `deir_test_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  admin(server).exec(`CREATE DATABASE ${name}`);
  const url = new URL(URLS[server]!);
  url.pathname = `/${name}`;
  return { url: url.href, name, drop: () => admin(server).exec(`DROP DATABASE IF EXISTS ${name}${server === 'postgres' ? ' WITH (FORCE)' : ''}`) };
}

/** Ends every other connection to a database, as a server restart would. */
export function dropConnections(server: Server, name: string): void {
  const db = admin(server);
  if (server === 'postgres') {
    db.all('SELECT CAST(pg_terminate_backend(pid) AS TEXT) AS x FROM pg_stat_activity WHERE datname = ?', name);
    return;
  }
  for (const { id } of db.all<{ id: number }>('SELECT ID AS id FROM information_schema.PROCESSLIST WHERE DB = ?', name)) db.exec(`KILL ${id}`);
}

/** The tables of a database and their columns, sorted. */
export function schemaOf(db: Database): string[] {
  const sql = {
    sqlite: "SELECT m.name || '.' || c.name AS c FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'",
    postgres: "SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'public'",
    mysql: "SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE()",
  }[db.driver];
  return db.all<{ c: string }>(sql).map((r) => r.c).sort();
}

export function tablesOf(db: Database): string[] {
  return [...new Set(schemaOf(db).map((c) => c.split('.')[0]!))];
}
