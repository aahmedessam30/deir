// The event stream and the pages, answered by the Nest server with no office app behind them.
// The dashboard build (index.html for every page, /assets/ without the token) is in web.test; here: the
// placeholder pages without a build, and who may open them.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createUser } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { sandbox, type Sandbox } from './helpers.js';

const token = 'e9-token-0123456789abcdef01234';
const local = 'http://127.0.0.1';

describe('E9 routes are answered by Nest', () => {
  it('lists the event stream as moved', () => {
    assert.ok(isApiRoute('GET', '/api/events'));
  });
});

describe('placeholder pages in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  before(() => {
    sb = sandbox();
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('need the token, then answer the page', async () => {
    assert.equal((await app.request(`${local}/team`)).status, 403);
    const res = await app.request(`${local}/team?token=${token}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  it('answer 404 for a page that does not exist, and refuse a foreign Host', async () => {
    assert.equal((await app.request(`${local}/nowhere?token=${token}`)).status, 404);
    assert.equal((await app.request('http://evil.example.com/')).status, 403);
  });
});

describe('placeholder pages in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('send to /setup while no account exists, then to /login', async () => {
    const first = await app.request(`${base}/team`, { redirect: 'manual' });
    assert.deepEqual([first.status, first.headers.get('location')], [302, '/setup']);
    assert.equal((await app.request(`${base}/setup`)).status, 200);
    createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, sb.deirHome);
    const setup = await app.request(`${base}/setup`, { redirect: 'manual' });
    assert.deepEqual([setup.status, setup.headers.get('location')], [302, '/login']);
    const team = await app.request(`${base}/team`, { redirect: 'manual' });
    assert.deepEqual([team.status, team.headers.get('location')], [302, '/login']);
  });

  it('open the sign-in pages without a session', async () => {
    for (const p of ['/login', '/forgot', '/reset']) assert.equal((await app.request(`${base}${p}`)).status, 200, p);
  });

  it('answers the event stream only with a session', async () => {
    assert.equal((await app.request(`${base}/api/events`)).status, 401);
  });
});
