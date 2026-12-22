import type { Migration } from './index.js';

// The spend ledger (formerly DEIR_HOME/ledger.jsonl) and how far each transcript was counted (formerly
// DEIR_HOME/state/sessions/<hash>.json).
export const m0006Ledger: Migration = {
  version: 6,
  name: '0006_ledger',
  sql: `
    CREATE TABLE ledger_entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      day TEXT NOT NULL,
      at TEXT NOT NULL,
      company TEXT NOT NULL,
      project TEXT NOT NULL,
      agent TEXT NOT NULL,
      usd REAL NOT NULL,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      source TEXT NOT NULL,
      session TEXT
    ) STRICT;
    CREATE INDEX ledger_day ON ledger_entries (day);
    CREATE INDEX ledger_company_project ON ledger_entries (company, project, day);

    CREATE TABLE transcript_cursors (
      key TEXT PRIMARY KEY,
      transcript TEXT NOT NULL,
      lines INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `,
};
