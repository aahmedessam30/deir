import type { Migration } from './index.js';

// An approval can be withdrawn: Deir closes it when the item it waits for starts again (its kind changed), and
// nobody decided it. The status check gets 'withdrawn'. SQLite cannot change a check in place, so there the
// table is built again with the same columns, rows and row numbers, then its index and its sync triggers
// (as 0008 made them) are made again. Postgres and MySQL change the check itself; their triggers stay.
const SYNCED = "EXISTS (SELECT 1 FROM settings WHERE key = 'sync:link')";
const COLUMNS = 'seq, project, id, kind, title, feature, ref, data_json, requested_by, requested_at, status, source, decided_by, decided_at, note, user_id, device_id, origin_seq, server_decision_json';
const STATUSES = "'pending', 'approved', 'rejected', 'withdrawn'";

const trigger = (when: 'INSERT' | 'UPDATE') => `
    CREATE TRIGGER sync_approvals_${when.toLowerCase()} AFTER ${when} ON approvals WHEN ${SYNCED} AND NEW.device_id IS NULL BEGIN
      DELETE FROM sync_outbox WHERE kind = 'approval' AND project = NEW.project AND row_key = NEW.id AND status IN ('pending', 'held');
      INSERT INTO sync_outbox (kind, project, row_key, created_at) VALUES ('approval', NEW.project, NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;`;

export const m0011ApprovalWithdrawn: Migration = {
  version: 11,
  name: '0011_approval_withdrawn',
  sql: `
    CREATE TABLE approvals_next (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      feature TEXT,
      ref TEXT,
      data_json TEXT,
      requested_by TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN (${STATUSES})),
      source TEXT,
      decided_by TEXT,
      decided_at TEXT,
      note TEXT,
      user_id TEXT,
      device_id TEXT,
      origin_seq INTEGER,
      server_decision_json TEXT,
      UNIQUE (project, id)
    ) STRICT;
    INSERT INTO approvals_next (${COLUMNS}) SELECT ${COLUMNS} FROM approvals;
    DROP TABLE approvals;
    ALTER TABLE approvals_next RENAME TO approvals;
    CREATE INDEX approvals_project_status ON approvals (project, status);
    ${trigger('INSERT')}
    ${trigger('UPDATE')}
  `,
  remote: {
    // The names each database gave the check that 0003 wrote inline.
    postgres: ['ALTER TABLE approvals DROP CONSTRAINT approvals_status_check', `ALTER TABLE approvals ADD CONSTRAINT approvals_status_check CHECK (status IN (${STATUSES}))`],
    mysql: ['ALTER TABLE approvals DROP CHECK approvals_chk_1', `ALTER TABLE approvals ADD CONSTRAINT approvals_status_check CHECK (status IN (${STATUSES}))`],
  },
};
