import type { Migration } from './index.js';

// Phones paired with the local office ("deir share"). A pairing code lives 5 minutes and works once; a phone
// token is long-lived. Both are stored as sha256, never in plain text.
export const m0009Share: Migration = {
  version: 9,
  name: '0009_share',
  sql: `
    CREATE TABLE IF NOT EXISTS share_pairing_codes (
      code_hash TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS share_phones (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_seen_at TEXT,
      last_ip TEXT,
      revoked_at TEXT
    ) STRICT;
  `,
};
