// The database drivers: which one a DEIR_HOME uses, and the same behaviour on all of them. SQLite always runs;
// Postgres and MySQL run when DEIR_TEST_POSTGRES_URL / DEIR_TEST_MYSQL_URL name a server (see databases.ts).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import {
  checkCommand, closeHomeDbs, copyDatabase, createPairingCode, createUser, Database, databaseChoice, databaseFile, decide, decideToolCall, describeDatabase, enqueueHistory,
  eventStore, homeDb, listApprovals, listPhones, loadContext, MIGRATIONS, migrate, parseDatabaseUrl, readLedger, readSetting, recordSpend, redeemPairingCode, requestApproval,
  saveDatabaseChoice, writeSetting,
} from '@deir/core';
import { dropConnections, newDatabase, schemaOf, SERVERS } from './databases.js';
import { deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

const SECRET = 'pa55-w0rd';

describe('which database a DEIR_HOME uses', () => {
  let sb: Sandbox;
  beforeEach(() => {
    sb = sandbox();
    saveDatabaseChoice(sb.deirHome, null);
  });
  afterEach(() => {
    delete process.env.DEIR_DATABASE_URL;
    sb.cleanup();
  });

  it('is SQLite unless the variable or the file names a server; the variable wins, and only the driver and host are shown', () => {
    assert.equal(databaseChoice(sb.deirHome), null);
    saveDatabaseChoice(sb.deirHome, `mysql://sam:${encodeURIComponent('p@ss/word')}@db.example.com/deir?sslmode=require`);
    assert.deepEqual(databaseChoice(sb.deirHome), { driver: 'mysql', host: 'db.example.com', port: 3306, user: 'sam', password: 'p@ss/word', database: 'deir', tls: { verify: true } });
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(sb.deirHome, 'deir-database.json')).mode & 0o777, 0o600);
    process.env.DEIR_DATABASE_URL = `postgres://sam:${SECRET}@pg.example.com:6000/deir`;
    assert.equal(databaseChoice(sb.deirHome)?.port, 6000);
    assert.equal(describeDatabase(sb.deirHome), 'postgres on pg.example.com');
  });

  it('refuses an address it cannot use without repeating it, and never falls back to SQLite', () => {
    const cases = [`sqlite://sam:${SECRET}@h/deir`, `postgres://sam:${SECRET}@h:port/deir`, `postgres://sam:${SECRET}@h`, `postgres://${SECRET}`, `mysql://sam:${SECRET}@h/deir?ssl=true`, `mysql://sam:${SECRET}%zz@h/deir`];
    for (const url of cases) assert.throws(() => parseDatabaseUrl(url), (e: Error) => /not usable/.test(e.message) && !JSON.stringify([e.message, e.stack, { ...e }]).includes(SECRET), url);
    fs.mkdirSync(sb.deirHome, { recursive: true });
    fs.writeFileSync(path.join(sb.deirHome, 'deir-database.json'), `{ "url": "${SECRET}`);
    assert.throws(() => homeDb(sb.deirHome), (e: Error) => /deir-database\.json is not usable/.test(e.message) && !e.message.includes(SECRET));
    assert.ok(!fs.existsSync(databaseFile(sb.deirHome)));
  });

  it('with the server down: one clear line at once; the guard hook refuses the call and the other hooks stay quiet', () => {
    const repo = initProject(sb);
    closeHomeDbs();
    saveDatabaseChoice(sb.deirHome, `postgres://sam:${SECRET}@127.0.0.1:1/deir`);
    const status = deir(sb, ['data', 'status'], { cwd: repo });
    assert.equal(status.status, 1);
    assert.match(status.stderr, /^deir data: cannot open the Postgres database on 127\.0\.0\.1: the connection was refused[^\n]*\n$/);
    const guard = hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command: 'ls' } }, repo);
    assert.equal(guard.status, 2);
    assert.match(guard.stderr, /cannot open the Postgres database/);
    assert.deepEqual(hook(sb, 'stop', { session_id: 's1' }, repo), { status: 0, stdout: '', stderr: '' });
    assert.ok(![status, guard].some((r) => (r.stdout + r.stderr).includes(SECRET)));
  });

  it('keeps agents away from the address: the file, the variable, a search of DEIR_HOME and the command that changes it', () => {
    saveDatabaseChoice(sb.deirHome, `postgres://sam:${SECRET}@h/deir`);
    const file = path.join(sb.deirHome, 'deir-database.json');
    for (const c of [`cat ${file}`, 'echo $DEIR_DATABASE_URL', 'DEIR_DATABASE_URL=mysql://a:b@h/x deir gate', 'deir data connect', 'deir data disconnect']) assert.ok(checkCommand(c), c);
    for (const tool_name of ['Read', 'Write', 'Edit']) assert.ok(decideToolCall({ tool_name, tool_input: { file_path: file } }), tool_name);
    for (const tool_input of [{ path: file }, { path: sb.deirHome, pattern: 'postgres' }, { glob: 'deir-database.json' }]) assert.ok(decideToolCall({ tool_name: 'Grep', tool_input }), JSON.stringify(tool_input));
    assert.equal(checkCommand('deir data status'), null);
    const agent = deir(sb, ['data', 'connect'], { cwd: sb.dir, input: `postgres://sam:${SECRET}@h/deir\n`, env: { CLAUDECODE: '1' } });
    assert.equal(agent.status, 3);
    assert.equal(deir(sb, ['data', 'connect', `postgres://sam:${SECRET}@h/deir`], { cwd: sb.dir }).status, 64, 'the address is never an argument');
  });
});

/** Runs a script with the core in another process, against the same DEIR_HOME. */
function child(sb: Sandbox, script: string): Promise<string> {
  const core = import.meta.resolve('@deir/core');
  const p = spawn(process.execPath, ['--input-type=module', '-e', `import * as core from ${JSON.stringify(core)};\nconst home = process.env.DEIR_HOME;\n${script}`], { env: sb.env });
  let out = '';
  p.stdout.on('data', (d) => (out += String(d)));
  p.stderr.on('data', (d) => (out += String(d)));
  return new Promise((resolve) => p.on('close', (code) => resolve(code ? `exit ${code}: ${out}` : out)));
}

for (const server of ['sqlite', ...SERVERS] as const) {
  describe(`stores on ${server}`, () => {
    let sb: Sandbox;
    let made: ReturnType<typeof newDatabase> | undefined;
    before(() => {
      sb = sandbox();
      saveDatabaseChoice(sb.deirHome, null);
      if (server === 'sqlite') return;
      made = newDatabase(server);
      saveDatabaseChoice(sb.deirHome, made.url);
    });
    after(() => {
      closeHomeDbs();
      made?.drop();
      sb.cleanup();
    });
    const db = () => homeDb(sb.deirHome);

    it('has the tables and columns of SQLite after the migrations, which run once; a plain new column needs nothing more', () => {
      const sqlite = new Database(':memory:');
      assert.equal(db().driver, server);
      assert.deepEqual(schemaOf(db()), schemaOf(sqlite));
      assert.deepEqual(migrate(db(), MIGRATIONS), []);
      sqlite.close();
      if (server === 'sqlite') return;
      const own = newDatabase(server);
      try {
        const next = { version: 1000, name: 'next', sql: "ALTER TABLE ledger_entries ADD COLUMN note TEXT DEFAULT 'none';\nCREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, UNIQUE (key)) STRICT;" };
        const fresh = new Database(parseDatabaseUrl(own.url), [...MIGRATIONS, next]);
        assert.equal(fresh.run('INSERT INTO notes (key) VALUES (?)', 'a'), 1);
        assert.ok(schemaOf(fresh).includes('ledger_entries.note'));
        fresh.close();
      } finally {
        own.drop();
      }
      assert.throws(() => migrate(db(), [...MIGRATIONS, { version: 1000, name: 'bad', sql: 'CREATE TRIGGER t AFTER INSERT ON events BEGIN SELECT 1; END;' }]), /has triggers/);
    });

    it('moves an older database to the withdrawn approval status: rows, row numbers, index and sync triggers stay', () => {
      const own = server === 'sqlite' ? null : newDatabase(server);
      const old = new Database(own ? parseDatabaseUrl(own.url) : ':memory:', MIGRATIONS.filter((m) => m.version < 11));
      try {
        const add = (id: string, status: string) =>
          old.run('INSERT INTO approvals (project, id, kind, title, requested_by, requested_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)', 'p', id, 'G1', 'Criteria', 'ba', '2026-01-01T00:00:00.000Z', status);
        add('ap-000001', 'approved');
        add('ap-000002', 'pending');
        assert.throws(() => add('ap-000003', 'withdrawn'), 'the older check refuses it');
        assert.deepEqual(migrate(old, MIGRATIONS), ['0011_approval_withdrawn']);
        assert.equal(old.run("UPDATE approvals SET status = 'withdrawn' WHERE id = ?", 'ap-000002'), 1);
        assert.throws(() => old.run("UPDATE approvals SET status = 'gone' WHERE id = ?", 'ap-000001'));
        add('ap-000004', 'pending');
        // Postgres spends a row number on the insert the older check refused, so the new row only has to come after the kept ones.
        const rows = old.all<{ seq: number; id: string; status: string }>('SELECT seq, id, status FROM approvals ORDER BY seq').map((r) => ({ ...r }));
        assert.deepEqual(rows.slice(0, 2), [{ seq: 1, id: 'ap-000001', status: 'approved' }, { seq: 2, id: 'ap-000002', status: 'withdrawn' }]);
        assert.deepEqual([rows.length, rows[2]?.id, rows[2]?.status, (rows[2]?.seq ?? 0) > 2], [3, 'ap-000004', 'pending', true]);
        if (server === 'sqlite') {
          const kept = old.all<{ name: string }>("SELECT name FROM sqlite_master WHERE tbl_name = 'approvals' AND type IN ('index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
          assert.deepEqual(kept, ['approvals_project_status', 'sync_approvals_insert', 'sync_approvals_update']);
        }
        assert.deepEqual(schemaOf(old), schemaOf(db()));
      } finally {
        old.close();
        own?.drop();
      }
    });

    it('returns the values SQLite returns: whole numbers, fractions, null, any language, exact case and byte order', () => {
      const d = db();
      writeSetting(sb.deirHome, 'Case', { a: 'سلام 🌙 \\ \' " ?' });
      writeSetting(sb.deirHome, 'case', 2);
      writeSetting(sb.deirHome, 'case', 3);
      assert.deepEqual([readSetting(sb.deirHome, 'Case'), readSetting(sb.deirHome, 'case'), readSetting(sb.deirHome, 'CASE')], [{ a: 'سلام 🌙 \\ \' " ?' }, 3, undefined]);
      for (const k of ['b', 'B', 'a-1', 'a ', 'a', 'é']) writeSetting(sb.deirHome, `sort:${k}`, 1);
      assert.deepEqual(d.all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'sort:%' ORDER BY key").map((r) => r.key.slice(5)), ['B', 'a', 'a ', 'a-1', 'b', 'é']);
      recordSpend(sb.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'Ptah', usd: 0.0123, input_tokens: 5_000_000_000, output_tokens: 7, source: 'test' });
      const [spend] = readLedger(sb.deirHome);
      assert.deepEqual([spend?.usd, spend?.input_tokens, spend?.session], [0.0123, 5_000_000_000, undefined]);
      const row = d.get('SELECT COUNT(*) AS n, MAX(seq) AS top, SUM(output_tokens) AS total, MAX(session) AS none FROM ledger_entries');
      assert.deepEqual(row, Object.assign(Object.create(null), { n: 1, top: 1, total: 7, none: null }));
      assert.equal(d.run('UPDATE settings SET updated_at = updated_at WHERE key = ?', 'case'), 1, 'a row that matches counts, changed or not');
    });

    it('commits a transaction whole or not at all, and one write at a time across processes', async () => {
      const d = db();
      assert.throws(() => d.transaction(() => { writeSetting(sb.deirHome, 'half', 1); d.transaction(() => writeSetting(sb.deirHome, 'done', 1)); throw new Error('stop'); }), /stop/);
      assert.deepEqual([readSetting(sb.deirHome, 'half'), readSetting(sb.deirHome, 'done')], [undefined, undefined]);
      writeSetting(sb.deirHome, 'counter', 0);
      const count = `const db = core.homeDb(home);
        for (let i = 0; i < 40; i++) db.transaction(() => core.writeSetting(home, 'counter', core.readSetting(home, 'counter') + 1));`;
      assert.deepEqual(await Promise.all([child(sb, count), child(sb, count)]), ['', '']);
      assert.equal(readSetting(sb.deirHome, 'counter'), 80, 'no update is lost');
    });

    it('sets up a new database once when two processes open it together', { skip: server === 'sqlite' }, async () => {
      const own = newDatabase(server as 'postgres');
      const both = { ...sb, env: { ...sb.env, DEIR_DATABASE_URL: own.url } };
      try {
        const script = "process.stdout.write(String(core.homeDb(home).get('SELECT COUNT(*) AS n FROM schema_migrations').n));";
        assert.deepEqual(await Promise.all([child(both, script), child(both, script)]), [String(MIGRATIONS.length), String(MIGRATIONS.length)]);
      } finally {
        own.drop();
      }
    });

    it('keeps events, approvals (the first decision wins), accounts and paired phones', async () => {
      const repo = initProject(sb);
      const events = eventStore(repo, sb.deirHome);
      events.append({ type: 'handoff', actor: 'Ptah', feature: 'contact', data: { to: 'QA' } });
      assert.equal(events.list({ feature: 'contact' })[0]?.actor, 'Ptah');
      const ctx = loadContext(repo, sb.deirHome);
      const a = requestApproval(repo, { kind: 'G1', title: 'The spec', feature: 'contact', requested_by: 'Horus' });
      assert.equal(requestApproval(repo, { kind: 'G1', title: 'The spec', feature: 'contact', requested_by: 'Horus' }).id, a.id, 'asked twice, one approval');
      decide(ctx, a.id, 'approved', 'cli');
      assert.throws(() => decide(ctx, a.id, 'rejected', 'cli'));
      assert.equal(listApprovals(repo)[0]?.status, 'approved');
      await createUser({ email: 'sam@example.com', name: 'Sam Carter', password: 'correct horse battery' }, sb.deirHome);
      const { code } = createPairingCode(sb.deirHome);
      redeemPairingCode(code, 'Phone', '127.0.0.1', sb.deirHome);
      assert.throws(() => redeemPairingCode(code, 'Phone', '127.0.0.1', sb.deirHome));
      assert.equal(listPhones(sb.deirHome).length, 1);
    });

    it('fills the outbox from every synced table while there is a server link, one waiting row per changing record', () => {
      const d = db();
      const rows = () => d.all<{ kind: string; row_key: string; created_at: string }>('SELECT kind, row_key, created_at FROM sync_outbox ORDER BY id');
      const write = () => {
        d.run("INSERT INTO work_sessions (project, id, kind, role, cwd, started_at, last_at) VALUES ('p', 's-1', 'work', 'qa', '', '1', '1') ON CONFLICT (project, id) DO UPDATE SET last_at = excluded.last_at");
        d.run("UPDATE work_sessions SET last_at = '2' WHERE id = 's-1'");
        recordSpend(sb.deirHome, { company: 'northwind', project: 'p', agent: 'Ptah', usd: 1, input_tokens: 1, output_tokens: 1, source: 'test' });
      };
      write();
      assert.equal(rows().length, 0);
      writeSetting(sb.deirHome, 'sync:link', {});
      write();
      assert.deepEqual(rows().map((r) => r.kind), ['session', 'spend']);
      for (const r of rows()) assert.match(r.created_at, /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      const added = enqueueHistory(sb.deirHome, { server_id: 'srv', linked_at: new Date().toISOString() });
      assert.equal(added, rows().length, 'a new server gets everything');
      assert.equal(enqueueHistory(sb.deirHome, { server_id: 'srv', linked_at: '2030-01-01T00:00:00.000Z' }) > 0, false);
      const spend = "INSERT INTO ledger_entries (day, at, company, project, agent, usd, input_tokens, output_tokens, source, device_id, origin_seq) VALUES ('d', 't', '', 'p', 'a', 1, 1, 1, 's', 'dev', 5) ON CONFLICT DO NOTHING";
      assert.deepEqual([d.run(spend), d.run(spend)], [1, 0], 'a row sent twice is kept once');
    });

    it('goes on after the server dropped the connection; a transaction cut in the middle fails and saves nothing', { skip: server === 'sqlite' }, () => {
      const d = db();
      dropConnections(server as 'postgres', made!.name);
      writeSetting(sb.deirHome, 'after', 1);
      assert.throws(() => d.transaction(() => {
        writeSetting(sb.deirHome, 'cut', 1);
        dropConnections(server as 'postgres', made!.name);
        writeSetting(sb.deirHome, 'cut', 2);
      }), /lost/);
      assert.deepEqual([readSetting(sb.deirHome, 'after'), readSetting(sb.deirHome, 'cut')], [1, undefined]);
    });

    it('a connection dropped while a statement runs fails that statement at once', { skip: server === 'sqlite' }, () => {
      const d = db();
      const started = Date.now();
      assert.throws(() => d.transaction(() => {
        const drop = `import { dropConnections } from ${JSON.stringify(new URL('./databases.js', import.meta.url).href)}; setTimeout(() => dropConnections('${server}', '${made!.name}'), 500);`;
        spawn(process.execPath, ['--input-type=module', '-e', drop], { stdio: 'ignore' });
        d.get(server === 'mysql' ? 'SELECT SLEEP(25) AS x' : 'SELECT CAST(pg_sleep(25) AS TEXT) AS x');
      }), /lost/);
      assert.ok(Date.now() - started < 20_000);
      assert.equal(readSetting(sb.deirHome, 'after'), 1);
    });

    it('deir data connect --copy brings a SQLite database along: every row, ids go on where they were, the file untouched; a full database is refused', { skip: server === 'sqlite' }, () => {
      const from = sandbox();
      const own = newDatabase(server as 'postgres');
      try {
        saveDatabaseChoice(from.deirHome, null);
        const repo = initProject(from);
        const events = eventStore(repo, from.deirHome);
        for (let i = 0; i < 450; i++) events.append({ type: 'note', data: { i } });
        homeDb(from.deirHome).run('DELETE FROM events WHERE id = (SELECT MAX(id) FROM events)');
        writeSetting(from.deirHome, 'sync:link', { on: true });
        const last = homeDb(from.deirHome).get<{ id: number }>('SELECT MAX(id) AS id FROM events')!.id;
        const waiting = homeDb(from.deirHome).all('SELECT * FROM sync_outbox').length;
        closeHomeDbs();
        const before = fs.readFileSync(databaseFile(from.deirHome));

        const r = deir(from, ['data', 'connect', '--copy'], { cwd: from.dir, input: `${own.url}\n` });
        assert.equal(r.status, 0, r.stderr);
        assert.ok(!(r.stdout + r.stderr).includes(new URL(own.url).password));
        assert.deepEqual(fs.readFileSync(databaseFile(from.deirHome)), before);
        assert.equal(homeDb(from.deirHome).driver, server);
        assert.equal(homeDb(from.deirHome).all('SELECT * FROM sync_outbox').length, waiting, 'copying queues nothing');
        eventStore(repo, from.deirHome).append({ type: 'next' });
        assert.equal(homeDb(from.deirHome).get<{ id: number }>('SELECT MAX(id) AS id FROM events')!.id, last + 2, 'the id of the deleted event is not given again');
        assert.throws(() => copyDatabase(databaseFile(from.deirHome), parseDatabaseUrl(own.url)), /not empty/);
        assert.equal(deir(from, ['data', 'disconnect'], { cwd: from.dir }).status, 0);
        closeHomeDbs();
        assert.equal(homeDb(from.deirHome).driver, 'sqlite');
      } finally {
        from.cleanup();
        process.env.DEIR_HOME = sb.deirHome;
        own.drop();
      }
    });
  });
}

it('a server that takes the connection and never answers fails in seconds, not for ever', async () => {
  const silent = net.createServer(() => undefined);
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  try {
    const url = `postgres://sam:${SECRET}@127.0.0.1:${(silent.address() as net.AddressInfo).port}/deir`;
    const started = Date.now();
    assert.throws(() => new Database(parseDatabaseUrl(url)), /cannot open the Postgres database on 127\.0\.0\.1: no answer/);
    assert.ok(Date.now() - started < 15_000);
  } finally {
    silent.close();
  }
});

it('a server that takes the connection and closes it, as one does while it restarts, fails at once', async () => {
  // In a process of its own: this one waits for the answer.
  const closing = spawn(process.execPath, ['-e', "require('net').createServer((s) => s.end()).listen(0, '127.0.0.1', function () { console.log(this.address().port); })"], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const port = await new Promise<string>((resolve) => closing.stdout.once('data', (d) => resolve(String(d).trim())));
    for (const [driver, title] of [['postgres', 'Postgres'], ['mysql', 'MySQL']]) {
      const started = Date.now();
      assert.throws(() => new Database(parseDatabaseUrl(`${driver}://sam:${SECRET}@127.0.0.1:${port}/deir`)), new RegExp(`cannot open the ${title} database on 127\\.0\\.0\\.1`));
      assert.ok(Date.now() - started < 15_000, driver);
    }
  } finally {
    closing.kill();
  }
});
