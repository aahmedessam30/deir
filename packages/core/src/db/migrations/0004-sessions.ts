import type { Migration } from './index.js';

// Work sessions (formerly .deir/sessions/<id>.json) and the worktrees of work sessions (formerly
// .deir/worktrees.json), per project.
export const m0004Sessions: Migration = {
  version: 4,
  name: '0004_sessions',
  sql: `
    CREATE TABLE work_sessions (
      project TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      role TEXT NOT NULL,
      feature TEXT,
      lane TEXT,
      cwd TEXT NOT NULL,
      started_at TEXT NOT NULL,
      last_at TEXT NOT NULL,
      ended_at TEXT,
      ended_reason TEXT,
      PRIMARY KEY (project, id)
    ) STRICT;
    CREATE INDEX work_sessions_last ON work_sessions (project, last_at);

    CREATE TABLE worktrees (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      path TEXT NOT NULL,
      feature TEXT NOT NULL,
      lane TEXT,
      branch TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (project, path)
    ) STRICT;
  `,
};
