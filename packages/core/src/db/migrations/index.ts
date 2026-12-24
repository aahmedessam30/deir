// The database migrations, applied in order. A migration is never edited after it is merged: a change to the
// schema is a new migration with the next version.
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

/** One schema change. */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [m0001Init, m0002Events, m0003Approvals, m0004Sessions, m0005Features, m0006Ledger, m0007Devices, m0008Sync, m0009Share, m0010LedgerFeature];
