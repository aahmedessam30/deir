// The HTTP shell and the settings and profile routes, answered by Nest. The same rules the office
// had: the Host check, the token (header, ?token= on reads, the remembered cookie), the Origin of writes, the
// session in server mode, and the coded error answers.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, readPreferences, setMember } from '@deir/core';
import { isApiRoute, API_ROUTES } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { sandbox, type Sandbox } from './helpers.js';

const token = 'e1-token-0123456789abcdef0123';
const local = 'http://127.0.0.1';

describe('E1 routes are answered by Nest', () => {
  it('lists them as moved', () => {
    for (const r of ['GET /api/auth/status', 'GET /api/auth/me', 'GET /api/preferences', 'POST /api/preferences', 'GET /api/profile/name', 'POST /api/profile/name', 'GET /api/settings', 'GET /api/templates']) {
      assert.ok(API_ROUTES.includes(r), r);
      const [m, p] = r.split(' ');
      assert.ok(isApiRoute(m, `${p}?x=1`), r);
    }
  });
});

describe('the shell in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  before(() => {
    sb = sandbox();
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('needs the token; answers { error: { code, message } } with the security headers and no framework banner', async () => {
    const res = await app.request(`${local}/api/settings`);
    assert.equal(res.status, 403);
    assert.match(((await res.json()) as { error: { message: string } }).error.message, /missing or wrong token/);
    const ok = await app.request(`${local}/api/settings`, { headers: { 'x-deir-token': token } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.headers.get('x-frame-options'), 'DENY');
    assert.equal(ok.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(ok.headers.get('x-powered-by'), null);
    assert.equal(((await ok.json()) as { mode: string }).mode, 'local');
  });

  it('refuses a Host that is not this machine; accepts *.localhost', async () => {
    assert.equal((await app.request('http://evil.example.com/api/settings', { headers: { 'x-deir-token': token } })).status, 403);
    assert.equal((await app.request('http://deir.localhost/api/settings', { headers: { 'x-deir-token': token } })).status, 200);
  });

  it('remembers the browser by an HttpOnly cookie; a write by cookie needs this origin', async () => {
    const first = await app.request(`${local}/api/preferences?token=${token}`);
    assert.equal(first.status, 200);
    const set = first.headers.get('set-cookie') ?? '';
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    const cookie = set.split(';')[0] ?? '';
    assert.equal((await app.request(`${local}/api/preferences`, { headers: { cookie } })).status, 200);
    const body = JSON.stringify({ language: 'ar' });
    assert.equal((await app.request(`${local}/api/preferences`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body })).status, 403);
    const ok = await app.request(`${local}/api/preferences`, { method: 'POST', headers: { cookie, origin: local, 'content-type': 'application/json' }, body });
    assert.equal(ok.status, 200);
    assert.equal(readPreferences(sb.deirHome).language, 'ar');
    // A write never takes the token from the URL.
    assert.equal((await app.request(`${local}/api/preferences?token=${token}`, { method: 'POST', body })).status, 403);
  });

  it('validates the body: 400 with the reason; a broken body counts as {}', async () => {
    const headers = { 'x-deir-token': token, 'content-type': 'application/json' };
    const bad = await app.request(`${local}/api/preferences`, { method: 'POST', headers, body: JSON.stringify({ persona: 'yes' }) });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: { code: 'bad_request', message: 'persona must be true or false' } });
    assert.equal((await app.request(`${local}/api/preferences`, { method: 'POST', headers, body: '{not json' })).status, 200);
    const name = await app.request(`${local}/api/profile/name`, { method: 'POST', headers, body: JSON.stringify({ name: 'Sam Carter' }) });
    assert.deepEqual(await name.json(), { name: 'Sam Carter', asked: true });
    const shown = (await (await app.request(`${local}/api/profile/name`, { headers })).json()) as { shown: string };
    assert.equal(shown.shown, 'Sam Carter');
  });

  it('auth status, me and templates', async () => {
    const headers = { 'x-deir-token': token };
    assert.deepEqual(await (await app.request(`${local}/api/auth/status`, { headers })).json(), { mode: 'local', needsSetup: false });
    const me = (await (await app.request(`${local}/api/auth/me`, { headers })).json()) as { user: { workspaceOwner: boolean } };
    assert.equal(me.user.workspaceOwner, true);
    const t = (await (await app.request(`${local}/api/templates`, { headers })).json()) as { default: string; templates: unknown[] };
    assert.equal(t.default, 'software-company');
    assert.ok(t.templates.length > 0);
  });
});

describe('the shell in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let owner: string;
  let member: string;
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    const o = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, sb.deirHome);
    const m = createUser({ name: 'Willow Lee', email: 'willow@example.com', password: 'a-long-password-2' }, sb.deirHome);
    setMember('northwind', m.id, 'member', sb.deirHome);
    owner = `deir_session=${createSession(o.id, sb.deirHome).token}`;
    member = `deir_session=${createSession(m.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('auth status works before signing in; everything else answers 401', async () => {
    assert.deepEqual(await (await app.request(`${base}/api/auth/status`)).json(), { mode: 'server', needsSetup: false });
    const res = await app.request(`${base}/api/settings`);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: { code: 'not_signed_in', message: 'login required' } });
    assert.equal((await app.request(`${base}/api/settings`, { headers: { cookie: 'deir_session=wrong' } })).status, 401);
  });

  it('a write must come from this origin, signed in or not', async () => {
    const body = JSON.stringify({ language: 'ar' });
    assert.equal((await app.request(`${base}/api/preferences`, { method: 'POST', headers: { cookie: owner }, body })).status, 403);
    assert.equal((await app.request(`${base}/api/preferences`, { method: 'POST', headers: { cookie: owner, origin: 'https://evil.example.com' }, body })).status, 403);
    assert.equal((await app.request(`${base}/api/preferences`, { method: 'POST', headers: { cookie: owner, origin: base }, body })).status, 200);
  });

  it('only the workspace owner changes the preferences; the name belongs to the account', async () => {
    const res = await app.request(`${base}/api/preferences`, { method: 'POST', headers: { cookie: member, origin: base }, body: JSON.stringify({ language: 'en' }) });
    assert.equal(res.status, 403);
    assert.match(((await res.json()) as { error: { message: string } }).error.message, /only the workspace owner/);
    assert.equal((await app.request(`${base}/api/profile/name`, { method: 'POST', headers: { cookie: owner, origin: base }, body: JSON.stringify({ name: 'x' }) })).status, 400);
    const me = (await (await app.request(`${base}/api/auth/me`, { headers: { cookie: member } })).json()) as { mode: string; user: { name: string } };
    assert.deepEqual([me.mode, me.user.name], ['server', 'Willow Lee']);
  });
});
