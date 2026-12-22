// The sessions board, cleaning up a session and releasing the heavy lock, for both project scopes,
// answered by Nest (the Office screen's GET /api/office has its own test, m4-office). A viewer reads the board
// but does not manage it; only the organization's owner frees the lock or cleans up.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, readHeavyLock, setMember, tryTakeHeavyLock } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e6-token-0123456789abcdef01234';
const local = 'http://127.0.0.1';
const read = { 'x-deir-token': token };
const write = { ...read, origin: local };

describe('E6 routes are answered by Nest', () => {
  it('lists them as moved', () => {
    for (const [m, p] of [
      ['GET', '/api/office?org=northwind&project=willow-studio'],
      ['GET', '/api/companies/northwind/projects/willow-studio/sessions'],
      ['GET', '/api/projects/willow-studio/sessions'],
      ['POST', '/api/companies/northwind/projects/willow-studio/sessions/contact-form/cleanup'],
      ['POST', '/api/projects/willow-studio/sessions/contact-form/cleanup'],
      ['POST', '/api/companies/northwind/projects/willow-studio/heavy/release'],
      ['POST', '/api/projects/willow-studio/heavy/release'],
    ] as const) assert.ok(isApiRoute(m, p), `${m} ${p}`);
  });
});

describe('sessions and the heavy lock in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('the sessions board, the same through both scopes', async () => {
    const a = await app.request(`${local}/api/companies/northwind/projects/willow-studio/sessions`, { headers: read });
    assert.equal(a.status, 200);
    const board = (await a.json()) as { canManage: boolean; cleaned: unknown[] };
    assert.equal(board.canManage, true);
    assert.deepEqual(board.cleaned, []);
    assert.equal((await app.request(`${local}/api/projects/willow-studio/sessions?org=northwind`, { headers: read })).status, 200);
  });

  it('cleaning up a feature with no worktree ends its sessions', async () => {
    for (const url of [`${local}/api/companies/northwind/projects/willow-studio/sessions/contact-form/cleanup`, `${local}/api/projects/willow-studio/sessions/contact-form/cleanup?org=northwind`]) {
      const res = await app.request(url, { method: 'POST', headers: write });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { feature: 'contact-form', removed: false, message: 'no worktree for "contact-form"; its sessions are marked ended' });
    }
  });

  it('releases a held heavy lock, and answers null when none is held', async () => {
    assert.equal(tryTakeHeavyLock(root, { label: 'tests', command: 'npm test', by: 'human' }).ok, true);
    const res = await app.request(`${local}/api/companies/northwind/projects/willow-studio/heavy/release`, { method: 'POST', headers: write });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; released: { label: string; command: string } | null };
    assert.deepEqual([body.ok, body.released?.label, body.released?.command], [true, 'tests', 'npm test']);
    assert.equal(readHeavyLock(root), null);
    const again = await app.request(`${local}/api/projects/willow-studio/heavy/release?org=northwind`, { method: 'POST', headers: write });
    assert.deepEqual(await again.json(), { ok: true, released: null });
  });
});

describe('sessions in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let viewer: string;
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    initProject(sb);
    const v = createUser({ name: 'Willow Lee', email: 'willow@example.com', password: 'a-long-password-2' }, sb.deirHome);
    setMember('northwind', v.id, 'viewer', sb.deirHome);
    viewer = `deir_session=${createSession(v.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('a viewer reads the board without managing it, and cannot free the lock or clean up', async () => {
    const url = `${base}/api/companies/northwind/projects/willow-studio`;
    const board = (await (await app.request(`${url}/sessions`, { headers: { cookie: viewer } })).json()) as { canManage: boolean };
    assert.equal(board.canManage, false);
    const w = { cookie: viewer, origin: base };
    assert.equal((await app.request(`${url}/heavy/release`, { method: 'POST', headers: w })).status, 403);
    assert.equal((await app.request(`${url}/sessions/contact-form/cleanup`, { method: 'POST', headers: w })).status, 403);
  });
});
