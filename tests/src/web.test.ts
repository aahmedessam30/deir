// The server serving the built dashboard (apps/web -> apps/server/web-dist): /assets without the token
// or a session (but behind the local Host check), the single-page app's index.html for every page route,
// the same token, session and Origin checks as before, a Content-Security-Policy on the app, and the
// placeholder pages when no build exists.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { SPA_CSP } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { startServer } from '@deir/server';
import { createSession, createUser } from '@deir/core';
import { sandbox, writeFiles, type Sandbox } from './helpers.js';

const MARK = '<!-- deir-spa-test -->';
const token = 'local-token-0123456789abcdef';
const local = 'http://127.0.0.1:4417';
const base = 'http://office.test';

function webDir(sb: Sandbox): string {
  const dir = path.join(sb.dir, 'web-dist');
  writeFiles(dir, {
    'index.html': `<!doctype html><html><head>${MARK}<script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>`,
    'assets/app.js': 'console.log("deir");\n',
    'assets/app.css': 'body{color:red}\n',
    'assets/inter.woff2': 'wOF2',
    'assets/fonts/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  });
  return dir;
}

function assertSecurityHeaders(res: Response, what: string): void {
  assert.equal(res.headers.get('cache-control'), 'no-store', `${what}: no-store`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${what}: nosniff`);
  assert.equal(res.headers.get('x-frame-options'), 'DENY', `${what}: no framing`);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer', `${what}: no referrer`);
}

describe('office serves the dashboard: local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  before(() => {
    sb = sandbox();
    app = officeApp({ home: sb.deirHome, token, webDir: webDir(sb) });
  });
  after(() => sb.cleanup());

  it('serves /assets without the token, with types and the security headers', async () => {
    const js = await app.request(`${local}/assets/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.equal(await js.text(), 'console.log("deir");\n');
    assertSecurityHeaders(js, 'asset');
    assert.match((await app.request(`${local}/assets/app.css`)).headers.get('content-type') ?? '', /^text\/css/);
    assert.equal((await app.request(`${local}/assets/inter.woff2`)).headers.get('content-type'), 'font/woff2');
    assert.equal((await app.request(`${local}/assets/fonts/mark.svg`)).headers.get('content-type'), 'image/svg+xml');
  });

  it('keeps the Host check on assets, and refuses missing files and odd paths', async () => {
    assert.equal((await app.request('http://evil.example/assets/app.js')).status, 403, 'DNS rebinding');
    assert.equal((await app.request(`${local}/assets/nope.js`)).status, 404);
    assert.equal((await app.request(`${local}/assets/fonts`)).status, 404, 'a folder is not a file');
    for (const odd of ['/assets/..%2findex.html', '/assets/%2e%2e%2findex.html', '/assets/.hidden', '/assets/a%00.js', '/assets/']) {
      const res = await app.request(`${local}${odd}`);
      assert.equal(res.status, 404, odd);
      assert.ok(!(await res.text()).includes(MARK), `${odd} does not leak the index`);
    }
  });

  it('serves page routes without the token (a browser reload works), but the API and the event stream still need it', async () => {
    for (const p of ['/', '/approvals', '/orgs/northwind/projects/web', '/team', '/profile', '/login', '/no/such/page']) {
      const res = await app.request(`${local}${p}`);
      assert.equal(res.status, 200, p);
      assert.ok((await res.text()).includes(MARK), p);
      assert.equal(res.headers.get('content-security-policy'), SPA_CSP, p);
      assertSecurityHeaders(res, p);
    }
    assert.equal((await app.request(`${local}/budget`, { method: 'HEAD' })).status, 200, 'HEAD of a page');
    for (const p of ['/api/auth/me', '/api/auth/status', '/api/companies', '/api/home', '/api/events', '/api', '/api/']) {
      assert.equal((await app.request(`${local}${p}`)).status, 403, p);
    }
    assert.equal((await app.request(`${local}/api/companies`, { headers: { 'x-deir-token': 'wrong-token-0123456789abc' } })).status, 403);
    assert.equal((await app.request('http://evil.example/approvals')).status, 403, 'the Host check still applies to pages');
    assert.equal((await app.request(`${local}/approvals`, { method: 'POST' })).status, 403, 'a POST to a page path still needs the token');
  });

  it('answers every page route with the app, with a Content-Security-Policy', async () => {
    for (const p of ['/', '/approvals', '/communications', '/office', '/orgs/northwind', '/orgs/northwind/projects/web/features/contact-form', '/projects/new', '/team', '/profile', '/no/such/page']) {
      const res = await app.request(`${local}${p}?token=${token}`);
      assert.equal(res.status, 200, p);
      assert.match(res.headers.get('content-type') ?? '', /^text\/html/, p);
      assert.ok((await res.text()).includes(MARK), p);
      assert.equal(res.headers.get('content-security-policy'), SPA_CSP, p);
      assertSecurityHeaders(res, p);
    }
    const viaHeader = await app.request(`${local}/budget`, { headers: { 'x-deir-token': token } });
    assert.equal(viaHeader.status, 200);
    assert.match(SPA_CSP, /script-src 'self'(;|$)/);
    assert.match(SPA_CSP, /frame-ancestors 'none'/);
    assert.ok(!SPA_CSP.includes('unsafe-inline') && !SPA_CSP.includes('unsafe-eval'));
  });

  it('keeps the API as JSON: unknown API paths are 404, auth status says local', async () => {
    const res = await app.request(`${local}/api/no-such-route`, { headers: { 'x-deir-token': token } });
    assert.equal(res.status, 404);
    assert.ok(!(await res.text()).includes(MARK));
    const status = await app.request(`${local}/api/auth/status`, { headers: { 'x-deir-token': token } });
    assert.deepEqual(await status.json(), { mode: 'local', needsSetup: false });
  });

  it('writes still need the token header (not the query string)', async () => {
    const res = await app.request(`${local}/api/companies/northwind/members?token=${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 403);
  });
});

describe('office serves the dashboard: server mode', () => {
  let sb: Sandbox;
  let dir: string;
  before(() => {
    sb = sandbox();
    dir = webDir(sb);
  });
  after(() => sb.cleanup());
  const server = () => officeApp({ home: sb.deirHome, mode: 'server', webDir: dir, setupToken: 'setup-token-abcdef0123456789' });

  it('serves assets and the sign-in pages without a session', async () => {
    const app = server();
    const js = await app.request(`${base}/assets/app.js`);
    assert.equal(js.status, 200);
    assertSecurityHeaders(js, 'asset');
    for (const p of ['/setup?token=setup-token-abcdef0123456789', '/login', '/forgot', '/reset?token=abc']) {
      const res = await app.request(`${base}${p}`);
      assert.equal(res.status, 200, p);
      assert.ok((await res.text()).includes(MARK), p);
      assert.equal(res.headers.get('content-security-policy'), SPA_CSP, p);
    }
  });

  it('sends signed-out people to setup, then to /login, and answers the API with 401', async () => {
    const app = server();
    const first = await app.request(`${base}/approvals`);
    assert.equal(first.status, 302);
    assert.equal(first.headers.get('location'), '/setup');
    const owner = createUser({ name: 'Owner', email: 'owner@example.com', password: 'owner-password-1', workspaceOwner: true }, sb.deirHome);
    for (const p of ['/', '/approvals', '/orgs/northwind/projects/web', '/profile', '/team']) {
      const res = await app.request(`${base}${p}`);
      assert.equal(res.status, 302, p);
      assert.equal(res.headers.get('location'), '/login', p);
    }
    assert.equal((await app.request(`${base}/setup`)).headers.get('location'), '/login', 'setup closes once an account exists');
    assert.equal((await app.request(`${base}/api/auth/me`)).status, 401);
    assert.deepEqual(await (await app.request(`${base}/api/auth/status`)).json(), { mode: 'server', needsSetup: false });

    const cookie = `deir_session=${createSession(owner.id, sb.deirHome).token}`;
    for (const p of ['/', '/approvals', '/orgs/northwind/projects/web', '/profile', '/team', '/no/such/page']) {
      const res = await app.request(`${base}${p}`, { headers: { cookie } });
      assert.equal(res.status, 200, p);
      assert.ok((await res.text()).includes(MARK), p);
    }
    assert.equal((await app.request(`${base}/api/nope`, { headers: { cookie } })).status, 404);
    const write = await app.request(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(write.status, 403, 'Origin check on writes');
  });
});

describe('office without a dashboard build', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('serves the placeholder pages (no webDir, or a folder with no index.html)', async () => {
    const empty = path.join(sb.dir, 'empty-dist');
    fs.mkdirSync(path.join(empty, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(empty, 'assets', 'app.js'), 'x');
    for (const app of [officeApp({ home: sb.deirHome, token }), officeApp({ home: sb.deirHome, token, webDir: empty }), officeApp({ home: sb.deirHome, token, webDir: null })]) {
      const res = await app.request(`${local}/?token=${token}`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /Placeholder page/);
      assert.equal(res.headers.get('content-security-policy'), null);
      assert.equal((await app.request(`${local}/assets/app.js`)).status, 403, 'no public assets without a build');
      assert.equal((await app.request(`${local}/approvals?token=${token}`)).status, 404, 'no SPA routes without a build');
    }
  });

  it('startServer serves a given build over HTTP, and null means placeholders', async () => {
    const dir = webDir(sb);
    const office = await startServer({ home: sb.deirHome, port: 0, webDir: dir });
    try {
      const at = `http://127.0.0.1:${office.port}`;
      assert.equal((await fetch(`${at}/assets/app.js`)).status, 200);
      assert.equal((await fetch(`${at}/`)).status, 200, 'pages need no token');
      assert.equal((await fetch(`${at}/api/companies`)).status, 403, 'the API does');
      assert.ok((await (await fetch(office.url)).text()).includes(MARK));
    } finally {
      await office.close();
    }
    const plain = await startServer({ home: sb.deirHome, port: 0, webDir: null });
    try {
      assert.equal((await fetch(`http://127.0.0.1:${plain.port}/assets/app.js`)).status, 403);
      assert.match(await (await fetch(plain.url)).text(), /Placeholder page/);
    } finally {
      await plain.close();
    }
  });
});
