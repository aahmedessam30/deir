import type { Migration } from './index.js';

// The feature each spend belongs to. Rows from before stay empty: they are shown as not linked to a feature.
export const m0010LedgerFeature: Migration = {
  version: 10,
  name: '0010_ledger_feature',
  sql: 'ALTER TABLE ledger_entries ADD COLUMN feature TEXT;',
};
