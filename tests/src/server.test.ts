// The NestJS server on SQLite, with the routes not moved yet handed to the Hono app.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { NotFoundException } from '@nestjs/common';
import { ConflictError, HttpError, createServerApp, Database, ErrorFilter, migrate, MIGRATIONS, startServer, type ServerApp } from '@deir/server';
import { readPreferences } from '@deir/core';
import { SUITE_SERVER } from './databases.js';
import { sandbox, type Sandbox } from './helpers.js';

describe('server database (node:sqlite)', () => {
  it('applies the migrations once, in order, and records them; a failing one writes nothing of itself and keeps the ones before it', () => {
    const db = new Database(':memory:');
    const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name);
    for (const t of ['schema_migrations', 'settings', 'imports', 'events']) assert.ok(tables.includes(t), t);
    assert.deepEqual(migrate(db, MIGRATIONS), [], 'a second run applies nothing');
    assert.equal(db.all('SELECT * FROM schema_migrations').length, MIGRATIONS.length);
    db.close();

    const empty = new Database(':memory:', []);
    const good = { version: 1, name: 'good', sql: 'CREATE TABLE a (x INTEGER)' };
    const bad = { version: 2, name: 'bad', sql: 'CREATE TABLE b (x INTEGER); CREATE TABLE nope (' };
    assert.throws(() => migrate(empty, [good, bad]));
    const kept = empty.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name);
    assert.deepEqual(kept, ['a', 'schema_migrations'], 'a failing migration writes nothing of itself');
    assert.deepEqual(empty.all<{ version: number }>('SELECT version FROM schema_migrations').map((r) => r.version), [1]);
    assert.throws(() => migrate(empty, [bad, good]), /out of order/);
    empty.close();
  });

  it('a transaction commits on return and rolls back on throw; a nested one joins the outer', () => {
    const db = new Database(':memory:');
    const put = (k: string) => db.run('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)', k, '1', 'now');
    db.transaction(() => put('kept'));
    assert.throws(() =>
      db.transaction(() => {
        put('outer');
        db.transaction(() => put('inner'));
        throw new Error('stop');
      }),
    );
    assert.deepEqual(db.all<{ key: string }>('SELECT key FROM settings').map((r) => r.key), ['kept']);
    db.close();
  });
});

describe('server errors', () => {
  it('typed errors answer { error: { code, message, details } } with their status; unknown errors hide the cause behind a request id', () => {
    const logged: string[] = [];
    const filter = new ErrorFilter((line) => logged.push(line));
    assert.deepEqual(filter.toAnswer(new ConflictError('already_decided', 'decided already')), [409, { error: { code: 'already_decided', message: 'decided already' } }]);
    assert.deepEqual(filter.toAnswer(new HttpError(429, 'too many', 30)), [429, { error: { code: 'rate_limited', message: 'too many' } }]);
    assert.deepEqual(filter.toAnswer(new HttpError(401, 'wrong email or password', undefined, undefined, 'wrong_credentials')), [401, { error: { code: 'wrong_credentials', message: 'wrong email or password' } }]);
    assert.deepEqual(filter.toAnswer(new HttpError(404, 'no folder', undefined, { check: { exists: false } })), [404, { error: { code: 'not_found', message: 'no folder', details: { check: { exists: false } } } }]);
    assert.deepEqual(filter.toAnswer(new NotFoundException()), [404, { error: { code: 'not_found', message: 'not found' } }]);
    const [status, body] = filter.toAnswer(new Error('secret path C:/x'));
    assert.equal(status, 500);
    assert.equal(body.error.code, 'internal_error');
    assert.equal(body.error.message, 'something went wrong on the server');
    assert.ok(!JSON.stringify(body).includes('secret path'));
    assert.ok(logged[0]?.includes(String(body.error.details?.request_id)) && logged[0].includes('secret path'));
  });
});

describe('server over HTTP: Nest routes and the routes not moved yet', () => {
  let sb: Sandbox;
  let app: ServerApp;
  let server: http.Server;
  let base: string;
  const token = 'server-token-0123456789abcdef';
  before(async () => {
    sb = sandbox();
    app = await createServerApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', pollMs: 50 });
    server = http.createServer(app.handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await app.close();
    sb.cleanup();
  });

  it('GET /api/health answers without a token, with no data and the security headers; every other API route passes the token, the Host check and the JSON body', async () => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok', mode: 'local', schema: MIGRATIONS.length });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');

    assert.equal((await fetch(`${base}/api/companies`)).status, 403);
    assert.equal((await fetch(`${base}/api/companies`, { headers: { 'x-deir-token': token } })).status, 200);
    const evil = await new Promise<number>((resolve) => {
      http.get(`${base}/api/companies`, { headers: { 'x-deir-token': token, host: 'evil.example.com' } }, (res) => resolve(res.statusCode ?? 0));
    });
    assert.equal(evil, 403);
    const headers = { 'x-deir-token': token, 'content-type': 'application/json' };
    const ok = await fetch(`${base}/api/preferences`, { method: 'POST', headers, body: JSON.stringify({ language: 'ar' }) });
    assert.equal(ok.status, 200);
    assert.equal(readPreferences(sb.deirHome).language, 'ar');
    assert.equal((await fetch(`${base}/api/preferences`, { method: 'POST', headers, body: JSON.stringify({ language: 'de' }) })).status, 400);
  });

  it('the event stream answers as Server-Sent Events', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events?token=${token}`, { signal: ctrl.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    ctrl.abort();
    await res.body?.cancel().catch(() => undefined);
  });
});

describe('startServer', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('makes DEIR_HOME/deir.db in WAL mode and serves; a second server on the same port says so', async () => {
    const office = await startServer({ home: sb.deirHome, port: 0, webDir: null });
    try {
      assert.equal((await fetch(`http://127.0.0.1:${office.port}/api/health`)).status, 200);
      for (const f of ['deir.db', 'deir.db-wal']) assert.equal(fs.existsSync(path.join(sb.deirHome, f)), !SUITE_SERVER, f);
      await assert.rejects(startServer({ home: sb.deirHome, port: office.port, webDir: null }), /already in use/);
    } finally {
      await office.close();
    }
  });
});
