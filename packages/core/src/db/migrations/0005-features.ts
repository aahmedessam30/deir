import type { Migration } from './index.js';

// Feature status (formerly .deir/features/<slug>/status.json), the active feature (formerly
// .deir/local/active.json) and releases (formerly .deir/releases/<version>.yaml), per project. The feature's
// documents (brief, spec, plan, ...) stay files in the repo: the agents read and write them.
export const m0005Features: Migration = {
  version: 5,
  name: '0005_features',
  sql: `
    CREATE TABLE features (
      project TEXT NOT NULL,
      slug TEXT NOT NULL,
      status_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project, slug)
    ) STRICT;

    CREATE TABLE active_features (
      project TEXT PRIMARY KEY,
      feature TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE releases (
      project TEXT NOT NULL,
      version TEXT NOT NULL,
      release_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (project, version)
    ) STRICT;
  `,
};
