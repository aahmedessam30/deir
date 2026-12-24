import type { Migration } from './index.js';

// Sync between a linked laptop and a Deir server.
//
// Laptop side: sync_outbox lists the rows waiting to go up. Triggers on the synced tables add a row in the same
// transaction as the write, whoever writes (a hook, the CLI or the service), but only while this laptop has a
// server link (the "sync:link" setting). A pending row of a changing record (a session, a feature, an approval)
// is replaced by the newer one, so ten updates before a send become one item; the record itself is read and
// cut to its allowed fields when it is sent.
//
// Server side: the synced rows land in the same tables, keyed "org/id" ("-/id" for a standalone project)
// instead of a path, with the user, the device and the laptop's own row number (origin_seq). sync_down is the
// queue of what goes to one device (approval decisions), sync_cursors how far each device has read it, and
// sync_audit what linked laptops changed (pushes, overridden decisions).
const SYNCED = "EXISTS (SELECT 1 FROM settings WHERE key = 'sync:link')";

const changing = (table: string, kind: string, rowKey: string, project = 'NEW.project') => `
    CREATE TRIGGER sync_${table}_insert AFTER INSERT ON ${table} WHEN ${SYNCED} AND NEW.device_id IS NULL BEGIN
      DELETE FROM sync_outbox WHERE kind = '${kind}' AND project = ${project} AND row_key = ${rowKey} AND status IN ('pending', 'held');
      INSERT INTO sync_outbox (kind, project, row_key, created_at) VALUES ('${kind}', ${project}, ${rowKey}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;
    CREATE TRIGGER sync_${table}_update AFTER UPDATE ON ${table} WHEN ${SYNCED} AND NEW.device_id IS NULL BEGIN
      DELETE FROM sync_outbox WHERE kind = '${kind}' AND project = ${project} AND row_key = ${rowKey} AND status IN ('pending', 'held');
      INSERT INTO sync_outbox (kind, project, row_key, created_at) VALUES ('${kind}', ${project}, ${rowKey}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;`;

const appendOnly = (table: string, kind: string, rowKey: string, project: string) => `
    CREATE TRIGGER sync_${table}_insert AFTER INSERT ON ${table} WHEN ${SYNCED} AND NEW.device_id IS NULL BEGIN
      INSERT INTO sync_outbox (kind, project, row_key, created_at) VALUES ('${kind}', ${project}, ${rowKey}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;`;

// The same triggers for Postgres and MySQL. [table, kind, project, row key, replaces a waiting row]
const TRIGGERS: [string, string, string, string, boolean][] = [
  ['work_sessions', 'session', 'NEW.project', 'NEW.id', true],
  ['features', 'feature', 'NEW.project', 'NEW.slug', true],
  ['approvals', 'approval', 'NEW.project', 'NEW.id', true],
  ['events', 'event', 'NEW.project', 'CAST(NEW.id AS CHAR(20))', false],
  ['ledger_entries', 'spend', "CONCAT(NEW.company, '/', NEW.project)", 'CAST(NEW.seq AS CHAR(20))', false],
];

const postgresTriggers = TRIGGERS.flatMap(([table, kind, project, rowKey, changes]) => {
  const key = rowKey.replace('CHAR(20)', 'TEXT');
  return [
    `CREATE FUNCTION sync_${table}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.device_id IS NULL AND ${SYNCED} THEN
        ${changes ? `DELETE FROM sync_outbox WHERE kind = '${kind}' AND project = ${project} AND row_key = ${key} AND status IN ('pending', 'held');` : ''}
        INSERT INTO sync_outbox (kind, project, row_key, created_at)
          VALUES ('${kind}', ${project}, ${key}, to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
      END IF;
      RETURN NULL;
    END $$`,
    `CREATE TRIGGER sync_${table} AFTER INSERT${changes ? ' OR UPDATE' : ''} ON ${table} FOR EACH ROW EXECUTE FUNCTION sync_${table}()`,
  ];
});

const mysqlTriggers = TRIGGERS.flatMap(([table, kind, project, rowKey, changes]) =>
  (changes ? ['insert', 'update'] : ['insert']).map((when) => `CREATE TRIGGER sync_${table}_${when} AFTER ${when.toUpperCase()} ON ${table} FOR EACH ROW BEGIN
      IF NEW.device_id IS NULL AND ${SYNCED.replace('key =', '`key` =')} THEN
        ${changes ? `DELETE FROM sync_outbox WHERE kind = '${kind}' AND project = ${project} AND row_key = ${rowKey} AND status IN ('pending', 'held');` : ''}
        INSERT INTO sync_outbox (kind, project, row_key, created_at)
          VALUES ('${kind}', ${project}, ${rowKey}, CONCAT(LEFT(DATE_FORMAT(UTC_TIMESTAMP(3), '%Y-%m-%dT%H:%i:%s.%f'), 23), 'Z'));
      END IF;
    END`),
);

const originColumns = (table: string) => `
    ALTER TABLE ${table} ADD COLUMN user_id TEXT;
    ALTER TABLE ${table} ADD COLUMN device_id TEXT;
    ALTER TABLE ${table} ADD COLUMN origin_seq INTEGER;`;

export const m0008Sync: Migration = {
  version: 8,
  name: '0008_sync',
  sql: `
    CREATE TABLE sync_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      project TEXT NOT NULL,
      row_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'held', 'sent', 'rejected')),
      attempts INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT,
      last_error TEXT
    ) STRICT;
    CREATE INDEX sync_outbox_status ON sync_outbox (status, id);
    CREATE INDEX sync_outbox_row ON sync_outbox (kind, project, row_key);

    ${originColumns('events')}
    ${originColumns('work_sessions')}
    ${originColumns('features')}
    ${originColumns('approvals')}
    ${originColumns('ledger_entries')}
    CREATE UNIQUE INDEX events_origin ON events (device_id, origin_seq) WHERE device_id IS NOT NULL;
    CREATE UNIQUE INDEX ledger_origin ON ledger_entries (device_id, origin_seq) WHERE device_id IS NOT NULL;
    ALTER TABLE approvals ADD COLUMN server_decision_json TEXT;

    ${changing('work_sessions', 'session', 'NEW.id')}
    ${changing('features', 'feature', 'NEW.slug')}
    ${changing('approvals', 'approval', 'NEW.id')}
    ${appendOnly('events', 'event', 'CAST(NEW.id AS TEXT)', 'NEW.project')}
    ${appendOnly('ledger_entries', 'spend', 'CAST(NEW.seq AS TEXT)', "NEW.company || '/' || NEW.project")}

    CREATE TABLE sync_down (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      project_json TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX sync_down_device ON sync_down (device_id, seq);

    CREATE TABLE sync_cursors (
      device_id TEXT NOT NULL,
      stream TEXT NOT NULL,
      cursor INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (device_id, stream)
    ) STRICT;

    CREATE TABLE sync_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      user_id TEXT,
      device_id TEXT,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      detail_json TEXT,
      notify_user_id TEXT,
      read_at TEXT
    ) STRICT;
    CREATE INDEX sync_audit_notify ON sync_audit (notify_user_id, at);
  `,
  triggers: { postgres: postgresTriggers, mysql: mysqlTriggers },
};
