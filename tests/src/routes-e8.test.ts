// Signing in, the signed-in person's account, and members, answered by Nest. The full contracts
// stay in auth, account and standalone; here: every route is moved, local mode has no accounts, and the
// project members of both scopes, from adding to removing.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, setMember } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e8-token-0123456789abcdef01234';
const local = 'http://127.0.0.1';
const base = 'http://office.test';

describe('E8 routes are answered by Nest', () => {
  it('lists them as moved', () => {
    for (const [m, p] of [
      ['POST', '/api/auth/setup'],
      ['POST', '/api/auth/login'],
      ['POST', '/api/auth/logout'],
      ['POST', '/api/auth/forgot'],
      ['POST', '/api/auth/reset'],
      ['GET', '/api/me/profile'],
      ['PATCH', '/api/me/profile'],
      ['POST', '/api/me/password'],
      ['GET', '/api/me/sessions'],
      ['DELETE', '/api/me/sessions/s-1'],
      ['DELETE', '/api/me/sessions'],
      ['GET', '/api/companies/northwind/members'],
      ['POST', '/api/companies/northwind/members'],
      ['DELETE', '/api/companies/northwind/members/u-1'],
      ['GET', '/api/companies/northwind/projects/willow-studio/members'],
      ['GET', '/api/projects/willow-studio/members'],
      ['POST', '/api/companies/northwind/projects/willow-studio/members'],
      ['POST', '/api/projects/willow-studio/members'],
      ['DELETE', '/api/companies/northwind/projects/willow-studio/members/u-1'],
      ['DELETE', '/api/projects/willow-studio/members/u-1'],
    ] as const) assert.ok(isApiRoute(m, p), `${m} ${p}`);
  });
});

describe('local mode has no accounts', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  before(() => {
    sb = sandbox();
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('answers 404 for signing in and 409 for the account', async () => {
    const headers = { 'x-deir-token': token, origin: local, 'content-type': 'application/json' };
    assert.equal((await app.request(`${local}/api/auth/login`, { method: 'POST', headers, body: '{}' })).status, 404);
    const me = await app.request(`${local}/api/me/profile`, { headers });
    assert.equal(me.status, 409);
    assert.match(((await me.json()) as { error: { message: string } }).error.message, /^local mode has no accounts/);
  });

  it('still needs the token before anything else', async () => {
    assert.equal((await app.request(`${local}/api/auth/login`, { method: 'POST', headers: { origin: local } })).status, 403);
  });
});

describe('project members in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let owner: string;
  let willowId: string;
  before(() => {
    sb = sandbox();
    initProject(sb);
    const o = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, sb.deirHome);
    owner = `deir_session=${createSession(o.id, sb.deirHome).token}`;
    const w = createUser({ name: 'Willow Lee', email: 'willow@example.com', password: 'a-long-password-2' }, sb.deirHome);
    willowId = w.id;
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  const send = (url: string, method: string, body?: unknown) =>
    app.request(url, { method, headers: { cookie: owner, origin: base, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });

  it('adds, lists and removes, through both scopes', async () => {
    const add = await send(`${base}/api/companies/northwind/projects/willow-studio/members`, 'POST', { email: 'willow@example.com', role: 'viewer' });
    assert.equal(add.status, 200);
    assert.deepEqual(await add.json(), { org: 'northwind', project: 'willow-studio', userId: willowId, role: 'viewer', name: 'Willow Lee', email: 'willow@example.com' });
    const list = (await (await app.request(`${base}/api/projects/willow-studio/members?org=northwind`, { headers: { cookie: owner } })).json()) as {
      canManage: boolean;
      members: { email: string; role: string }[];
    };
    assert.equal(list.canManage, true);
    assert.deepEqual(list.members.map((m) => [m.email, m.role]), [['willow@example.com', 'viewer']]);
    assert.equal((await send(`${base}/api/projects/willow-studio/members/${willowId}?org=northwind`, 'DELETE')).status, 200);
    const again = await send(`${base}/api/companies/northwind/projects/willow-studio/members/${willowId}`, 'DELETE');
    assert.equal(again.status, 404);
  });

  it('refuses a bad role, an unknown account and the workspace owner', async () => {
    const url = `${base}/api/projects/willow-studio/members?org=northwind`;
    assert.equal((await send(url, 'POST', { email: 'willow@example.com', role: 'king' })).status, 400);
    assert.equal((await send(url, 'POST', { email: 'nobody@example.com' })).status, 404);
    assert.equal((await send(url, 'POST', { email: 'sam@example.com' })).status, 409);
  });

  it('an organization viewer reads members but does not manage them', async () => {
    setMember('northwind', willowId, 'viewer', sb.deirHome);
    const viewer = `deir_session=${createSession(willowId, sb.deirHome).token}`;
    const org = (await (await app.request(`${base}/api/companies/northwind/members`, { headers: { cookie: viewer } })).json()) as { canManage: boolean; members: { workspaceOwner: boolean }[] };
    assert.equal(org.canManage, false);
    assert.equal(org.members[0]?.workspaceOwner, true, 'the workspace owner comes first');
    const res = await app.request(`${base}/api/companies/northwind/members`, { method: 'POST', headers: { cookie: viewer, origin: base, 'content-type': 'application/json' }, body: '{"email":"sam@example.com"}' });
    assert.equal(res.status, 403);
  });
});
