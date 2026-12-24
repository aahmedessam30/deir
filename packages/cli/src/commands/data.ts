// deir data import [--dry-run] [--json] | status [--json]   the one-time move of the old state files into the
// database. Every store also imports its own files the first time it is opened; "import" does them all now.
// deir data connect [--copy] | disconnect   which database holds the state: deir.db, or a Postgres or MySQL server.
// The old files are kept beside their place as <name>.migrated-<date>, never deleted.
import fs from 'node:fs';
import { copyDatabase, Database, DATABASE_ENV, databaseFile, deirHome, describeDatabase, importAll, importStatus, parseDatabaseUrl, pendingImports, saveDatabaseChoice } from '@deir/core';
import { err, isAgentSession, out, outJson, parse, promptHidden, readStdin, UsageError } from '../args.js';

const where = (scope: string, home: string) => (scope === 'home' ? home : scope);

async function readAddress(): Promise<string> {
  if (!process.stdin.isTTY) return ((await readStdin()).split(/\r?\n/)[0] ?? '').trim();
  return (await promptHidden('Database address (postgres://user:password@host:5432/name or mysql://...; not shown): ')).trim();
}

/** Tries the server, copies deir.db into it when asked, then keeps the choice. With the variable set, it names the server and nothing is kept. */
async function connect(home: string, copy: boolean): Promise<number> {
  const env = process.env[DATABASE_ENV]?.trim();
  const url = env || (await readAddress());
  const address = parseDatabaseUrl(url, env ? DATABASE_ENV : undefined);
  const file = databaseFile(home);
  if (copy) {
    if (!fs.existsSync(file)) throw new Error(`there is no ${file} to copy`);
    const tables = copyDatabase(file, address);
    out(`copied ${tables.reduce((n, t) => n + t.rows, 0)} rows from ${file}, which stays as it was:`);
    for (const t of tables) out(`  ${t.table.padEnd(26)} ${String(t.rows).padStart(6)}`);
  } else {
    new Database(address).close();
    if (fs.existsSync(file)) out(`what is in ${file} was not copied (that is --copy, into an empty database)`);
  }
  if (!env) saveDatabaseChoice(home, url);
  out(`database: ${describeDatabase(home)}`, 'Restart the office if it is running: deir service restart');
  return 0;
}

export async function dataCommand(argv: string[]): Promise<number> {
  const a = parse(argv, { 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, copy: { type: 'boolean' } });
  const [what, extra] = a.positionals;
  const home = deirHome();
  if (what === 'connect' || what === 'disconnect') {
    if (isAgentSession()) {
      err(`deir data ${what} is for a human at a terminal, not for an agent session.`);
      return 3;
    }
    if (extra !== undefined) throw new UsageError('the address is not taken as an argument (its password would stay in your shell history); run "deir data connect" and type it when asked, or pipe it on stdin');
    if (what === 'connect') return connect(home, a.bool('copy'));
    if (process.env[DATABASE_ENV]?.trim()) throw new UsageError(`${DATABASE_ENV} is set and names the database: unset it instead`);
    saveDatabaseChoice(home, null);
    out(`database: ${describeDatabase(home)}`, 'What is on the server stays there. Restart the office if it is running: deir service restart');
    return 0;
  }
  if (what === 'status') {
    const done = importStatus(home);
    const pending = pendingImports(home);
    if (a.bool('json')) {
      outJson({ database: describeDatabase(home), imported: done, pending });
      return 0;
    }
    out(`database: ${describeDatabase(home)}`, '');
    out(done.length ? `imported (${done.length}):` : 'imported: nothing yet');
    for (const i of done) out(`  ${i.store.padEnd(26)} ${String(i.rows).padStart(6)}  ${where(i.scope, home)}  ${i.at.slice(0, 10)}`);
    out('', pending.length ? `still in old files (${pending.length}): run "deir data import"` : 'still in old files: none');
    for (const p of pending) out(`  ${p.store.padEnd(26)} ${String(p.items).padStart(6)}  ${where(p.scope, home)}`);
    return 0;
  }
  if (what === 'import') {
    const pending = pendingImports(home);
    if (a.bool('dry-run')) {
      if (a.bool('json')) outJson({ pending });
      else {
        out(pending.length ? `would import (${pending.length}):` : 'nothing to import');
        for (const p of pending) out(`  ${p.store.padEnd(26)} ${String(p.items).padStart(6)}  ${where(p.scope, home)}`, ...p.files.slice(0, 3).map((f) => `      ${f}`), ...(p.files.length > 3 ? [`      ... and ${p.files.length - 3} more`] : []));
      }
      return 0;
    }
    if (isAgentSession()) throw new UsageError('moving the state files is the human\'s step: run "deir data import" in your own terminal (an agent may run --dry-run or "deir data status")');
    const done = importAll(home);
    if (a.bool('json')) outJson({ imported: done });
    else {
      out(done.length ? `imported (${done.length}):` : 'nothing to import');
      for (const i of done) out(`  ${i.store.padEnd(26)} ${String(i.rows).padStart(6)}  ${where(i.scope, home)}`);
      if (done.length) out('', 'The old files are kept as <name>.migrated-<date>; nothing reads them again.');
    }
    return 0;
  }
  throw new UsageError('usage: deir data import [--dry-run] [--json] | status [--json] | connect [--copy] | disconnect');
}
