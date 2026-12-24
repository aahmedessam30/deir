// Which database a DEIR_HOME uses: its own SQLite file (deir.db), unless DEIR_DATABASE_URL or the file
// DEIR_HOME/deir-database.json names a Postgres or MySQL server. The variable wins over the file.
// The address holds a password: it is never printed. Messages name the driver and the host only.
import fs from 'node:fs';
import path from 'node:path';
import type { DriverName } from './driver.js';

export interface DatabaseAddress {
  driver: Exclude<DriverName, 'sqlite'>;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** null: no TLS. */
  tls: { verify: boolean; ca?: string } | null;
}

export const DATABASE_ENV = 'DEIR_DATABASE_URL';
/** The file that keeps the choice (private to its owner; the guard keeps agents out of it). */
export const DATABASE_CHOICE_FILE = 'deir-database.json';

const DRIVERS: Record<string, { driver: DatabaseAddress['driver']; port: number }> = {
  'postgres:': { driver: 'postgres', port: 5432 },
  'postgresql:': { driver: 'postgres', port: 5432 },
  'mysql:': { driver: 'mysql', port: 3306 },
};

/** Reads an address. `from` names where it was given, for the error: the address itself is never in it. */
export function parseDatabaseUrl(text: string, from = 'the database address'): DatabaseAddress {
  const bad = (why: string) => new Error(`${from} is not usable: ${why} (expected postgres://user:password@host:5432/name or mysql://user:password@host:3306/name)`);
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    throw bad('it is not a valid address; a special character in the password must be percent-encoded');
  }
  const kind = DRIVERS[url.protocol];
  if (!kind) throw bad('it starts with neither postgres:// nor mysql://');
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      throw bad('a % in it is not percent-encoded');
    }
  };
  const database = decode(url.pathname.slice(1));
  if (!url.hostname || !url.username || !database || database.includes('/')) throw bad('it needs a user, a host and one database name');
  for (const k of url.searchParams.keys()) if (k !== 'sslmode' && k !== 'sslrootcert') throw bad('its only options are sslmode and sslrootcert');
  const mode = url.searchParams.get('sslmode') ?? 'disable';
  if (!['disable', 'no-verify', 'require', 'verify-full'].includes(mode)) throw bad('sslmode is disable, no-verify, require or verify-full');
  const ca = url.searchParams.get('sslrootcert');
  return {
    driver: kind.driver,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port) || kind.port,
    user: decode(url.username),
    password: decode(url.password),
    database,
    tls: mode === 'disable' ? null : { verify: mode !== 'no-verify', ...(ca ? { ca } : {}) },
  };
}

const choiceFile = (home: string) => path.join(home, DATABASE_CHOICE_FILE);

/** The server this DEIR_HOME uses, or null for its SQLite file. A choice that cannot be read is an error, never SQLite. */
export function databaseChoice(home: string): DatabaseAddress | null {
  const env = process.env[DATABASE_ENV]?.trim();
  if (env) return parseDatabaseUrl(env, DATABASE_ENV);
  const from = `DEIR_HOME/${DATABASE_CHOICE_FILE}`;
  let text: string;
  try {
    text = fs.readFileSync(choiceFile(home), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`cannot read ${from} (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  let url: unknown;
  try {
    url = (JSON.parse(text) as { url?: unknown } | null)?.url;
  } catch {
    // the parser's message quotes the file
  }
  if (typeof url !== 'string') throw new Error(`${from} is not usable: expected { "url": "postgres://..." }`);
  return parseDatabaseUrl(url, from);
}

/** Keeps the choice in DEIR_HOME; null goes back to the SQLite file. */
export function saveDatabaseChoice(home: string, url: string | null): void {
  const file = choiceFile(home);
  if (url === null) {
    fs.rmSync(file, { force: true });
    return;
  }
  parseDatabaseUrl(url);
  fs.mkdirSync(home, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ url: url.trim() }, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The database as status output shows it: the file, or the driver and the host. */
export function describeDatabase(home: string): string {
  const choice = databaseChoice(home);
  return choice ? `${choice.driver} on ${choice.host}` : path.join(home, 'deir.db');
}
