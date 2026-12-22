import type { Migration } from './index.js';

// The one-time imports of the old files, and the project events (formerly .deir/events.jsonl).
// A project is keyed by its repo root (projectKey): worktrees share their main clone's key.
export const m0002Events: Migration = {
  version: 2,
  name: '0002_events',
  sql: `
    CREATE TABLE imports (
      store TEXT NOT NULL,
      scope TEXT NOT NULL,
      file TEXT NOT NULL,
      moved_to TEXT,
      rows INTEGER NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (store, scope)
    ) STRICT;

    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      at TEXT NOT NULL,
      type TEXT NOT NULL,
      actor TEXT,
      feature TEXT,
      session TEXT,
      data_json TEXT
    ) STRICT;
    CREATE INDEX events_project ON events (project, id);
    CREATE INDEX events_project_feature ON events (project, feature, id);
  `,
};
