import type { Migration } from './index.js';

// The first schema: the server's settings. The tables of each module come with the slice that moves it.
export const m0001Init: Migration = {
  version: 1,
  name: '0001_init',
  sql: `
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `,
};
