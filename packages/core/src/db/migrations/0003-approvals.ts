import type { Migration } from './index.js';

// Approvals (formerly .deir/approvals.jsonl, folded from "requested" and "decided" lines): one row each.
// A decision is an UPDATE of a pending row, so the first decision wins even with two deciders at once.
export const m0003Approvals: Migration = {
  version: 3,
  name: '0003_approvals',
  sql: `
    CREATE TABLE approvals (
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
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
      source TEXT,
      decided_by TEXT,
      decided_at TEXT,
      note TEXT,
      UNIQUE (project, id)
    ) STRICT;
    CREATE INDEX approvals_project_status ON approvals (project, status);
  `,
};
