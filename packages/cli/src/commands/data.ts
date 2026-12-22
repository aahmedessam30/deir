// deir data import [--dry-run] [--json] | status [--json]   the one-time move of the old state files into the
// database. Every store also imports its own files the first time it is opened; "import" does them all now.
// The old files are kept beside their place as <name>.migrated-<date>, never deleted.
import path from 'node:path';
import { deirHome, importAll, importStatus, pendingImports } from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';

const where = (scope: string, home: string) => (scope === 'home' ? home : scope);

export function dataCommand(argv: string[]): number {
  const a = parse(argv, { 'dry-run': { type: 'boolean' }, json: { type: 'boolean' } });
  const [what] = a.positionals;
  const home = deirHome();
  if (what === 'status') {
    const done = importStatus(home);
    const pending = pendingImports(home);
    if (a.bool('json')) {
      outJson({ database: path.join(home, 'deir.db'), imported: done, pending });
      return 0;
    }
    out(`database: ${path.join(home, 'deir.db')}`, '');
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
  throw new UsageError('usage: deir data import [--dry-run] [--json] | status [--json]');
}
