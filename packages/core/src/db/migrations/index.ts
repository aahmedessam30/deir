// The database migrations, applied in order. A migration is never edited after it is merged: a change to the
// schema is a new migration with the next version.
//
// Write a migration once, in SQLite's SQL: dialect.ts turns it into Postgres's and MySQL's. That covers
// CREATE TABLE ... STRICT, ALTER TABLE ... ADD COLUMN, CREATE [UNIQUE] INDEX, INSERT, UPDATE and DELETE with
// keywords in upper case, names in lower case and the types TEXT, INTEGER and REAL. Three things need care:
// - Triggers differ too much: write them for each database in `triggers` (see 0008-sync.ts).
// - MySQL indexes only a TEXT column that is indexed by the migration that adds it (it becomes a VARCHAR).
// - A name MySQL reserves (such as "key") goes in RESERVED in dialect.ts.
// - A change SQLite makes by building a table again (a CHECK) is written for the others in `remote` (see 0011).
// The database test compares the tables and columns of all three.
import { m0001Init } from './0001-init.js';
import { m0002Events } from './0002-events.js';
import { m0003Approvals } from './0003-approvals.js';
import { m0004Sessions } from './0004-sessions.js';
import { m0005Features } from './0005-features.js';
import { m0006Ledger } from './0006-ledger.js';
import { m0007Devices } from './0007-devices.js';
import { m0008Sync } from './0008-sync.js';
import { m0009Share } from './0009-share.js';
import { m0010LedgerFeature } from './0010-ledger-feature.js';
import { m0011ApprovalWithdrawn } from './0011-approval-withdrawn.js';

/** One schema change. */
export interface Migration {
  version: number;
  name: string;
  sql: string;
  /** What replaces the CREATE TRIGGER statements of `sql` on Postgres and MySQL, one statement each. */
  triggers?: { postgres: string[]; mysql: string[] };
  /** What Postgres and MySQL run instead of `sql`, one statement each, when SQLite's way does not carry over. */
  remote?: { postgres: string[]; mysql: string[] };
}

export const MIGRATIONS: readonly Migration[] = [m0001Init, m0002Events, m0003Approvals, m0004Sessions, m0005Features, m0006Ledger, m0007Devices, m0008Sync, m0009Share, m0010LedgerFeature, m0011ApprovalWithdrawn];
