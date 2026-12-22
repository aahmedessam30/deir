import type { Migration } from './index.js';

// Server mode: laptops linked to a user. A link code is made on the server, lives 10
// minutes and works once; a device token is long-lived and reaches only the sync routes. Both are stored as
// sha256, never in plain text. A rotated token keeps working for a short grace window (prev_token_hash) so a
// lost answer does not lock the laptop out. rate_limits holds counters that must survive a restart.
export const m0007Devices: Migration = {
  version: 7,
  name: '0007_devices',
  sql: `
    CREATE TABLE device_link_codes (
      code_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    ) STRICT;
    CREATE INDEX device_link_codes_user ON device_link_codes (user_id, expires_at);

    CREATE TABLE devices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      platform TEXT NOT NULL,
      deir_version TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      token_issued_at TEXT NOT NULL,
      prev_token_hash TEXT,
      prev_valid_until TEXT,
      created_at TEXT NOT NULL,
      last_seen_at TEXT,
      last_ip TEXT,
      revoked_at TEXT,
      revoked_by TEXT
    ) STRICT;
    CREATE INDEX devices_user ON devices (user_id);
    CREATE INDEX devices_prev_token ON devices (prev_token_hash);

    CREATE TABLE rate_limits (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      window_start INTEGER NOT NULL
    ) STRICT;
  `,
};
