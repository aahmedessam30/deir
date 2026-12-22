// Linking a laptop, the laptop half: the HTTPS rule, the token encrypted at rest,
// deir link / link status / unlink, the local Settings routes, and the service's 30-day rotation check. A real
// server app runs in this process (server mode, its own DEIR_HOME) on a loopback port and plays the server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  checkCommand, checkServerUrl, createLinkCode, createSession, createUser, homeDb, LinkError, linkLaptop, linkStatus, linkToken, revokeDevice, rotateIfDue,
  setMember, unlinkLaptop,
} from '@deir/core';
import { createServerApp, startLinkRotation, type ServerApp } from '@deir/server';
import { officeApp } from './office-app.js';
import { CLI, initProject, sandbox, type Sandbox } from './helpers.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The compiled CLI, run without blocking this process (the server it talks to runs here). */
function deirAsync(sb: Sandbox, args: string[], input: string, env: NodeJS.ProcessEnv = {}): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: sb.dir, env: { ...sb.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ status: code ?? -1, stdout, stderr }));
    child.stdin.end(input);
  });
}

interface TestServer {
  url: string;
  app: ServerApp;
  close(): Promise<void>;
}

async function startTestServer(home: string): Promise<TestServer> {
  const app = await createServerApp({ home, mode: 'server' });
  const server = http.createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    app,
    close: () => new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    }),
  };
}

describe('the server address rule', () => {
  it('takes https anywhere, plain http only on this machine (or with DEIR_SYNC_ALLOW_HTTP=1)', () => {
    assert.equal(checkServerUrl('https://deir.example.com/', {}), 'https://deir.example.com');
    assert.equal(checkServerUrl('https://deir.example.com:8443/deir/', {}), 'https://deir.example.com:8443/deir');
    assert.equal(checkServerUrl('http://localhost:4550', {}), 'http://localhost:4550');
    assert.equal(checkServerUrl('http://127.0.0.1:4550', {}), 'http://127.0.0.1:4550');
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof LinkError ? e.code : 'other';
      }
      return 'none';
    };
    assert.equal(code(() => checkServerUrl('http://deir.example.com', {})), 'server_url_insecure');
    assert.equal(code(() => checkServerUrl('http://192.168.1.20:4550', {})), 'server_url_insecure');
    assert.equal(checkServerUrl('http://server:4550', { DEIR_SYNC_ALLOW_HTTP: '1' }), 'http://server:4550');
    assert.equal(code(() => checkServerUrl('http://server:4550', { DEIR_SYNC_ALLOW_HTTP: 'true' })), 'server_url_insecure');
    for (const bad of ['deir.example.com', 'ftp://deir.example.com', 'https://sam:pw@deir.example.com', 'https://deir.example.com/?x=1', 'https://deir.example.com/#a']) {
      assert.equal(code(() => checkServerUrl(bad, {})), 'server_url_invalid', bad);
    }
  });

  it('the guard keeps agents away from linking and from the key file', () => {
    assert.ok(checkCommand('deir link https://deir.example.com'));
    assert.ok(checkCommand('node packages/cli/dist/main.js unlink'));
    assert.ok(checkCommand('cat ~/.deir/link.key'));
    assert.equal(checkCommand('deir link status --json'), null);
  });
});

describe('a laptop linked to a server', () => {
  let server: Sandbox;
  let laptop: Sandbox;
  let srv: TestServer;
  let sam = '';
  before(async () => {
    server = sandbox();
    initProject(server);
    laptop = sandbox();
    sam = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1' }, server.deirHome).id;
    setMember('northwind', sam, 'member', server.deirHome);
    srv = await startTestServer(server.deirHome);
  });
  after(async () => {
    await srv.close();
    await srv.app.close();
    laptop.cleanup();
    server.cleanup();
  });

  const code = () => createLinkCode(sam, server.deirHome).code;
  const syncProjects = (token: string) => fetch(`${srv.url}/api/sync/projects`, { headers: { authorization: `Bearer ${token}` } });

  it('links with a one-time code and keeps the token encrypted in deir.db', async () => {
    const s = await linkLaptop({ serverUrl: srv.url, code: code(), deviceName: 'willow-studio-mbp', home: laptop.deirHome });
    assert.equal(s.linked, true);
    assert.equal(s.user?.name, 'Sam Carter');
    assert.equal(s.device_name, 'willow-studio-mbp');
    assert.ok(!JSON.stringify(s).includes('deir_dt_'), 'the status never carries the token');
    const token = linkToken(laptop.deirHome)!;
    assert.match(token, /^deir_dt_/);
    const dump = JSON.stringify(homeDb(laptop.deirHome).all('SELECT * FROM settings'));
    assert.ok(!dump.includes(token) && !dump.includes(token.slice(8)), 'the token is not readable in deir.db');
    const key = path.join(laptop.deirHome, 'link.key');
    assert.ok(fs.existsSync(key));
    if (process.platform !== 'win32') assert.equal(fs.statSync(key).mode & 0o777, 0o600);
    const res = await syncProjects(token);
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as { projects: { id: string }[] }).projects.map((p) => p.id), ['willow-studio']);
    await assert.rejects(linkLaptop({ serverUrl: srv.url, code: code(), home: laptop.deirHome }), (e: unknown) => e instanceof LinkError && e.code === 'already_linked');
  });

  it('a changed key file makes the stored token unreadable, not wrong', () => {
    const key = path.join(laptop.deirHome, 'link.key');
    const saved = fs.readFileSync(key, 'utf8');
    fs.writeFileSync(key, Buffer.alloc(32, 7).toString('base64'));
    try {
      assert.throws(() => linkToken(laptop.deirHome), (e: unknown) => e instanceof LinkError && e.code === 'link_token_unreadable');
    } finally {
      fs.writeFileSync(key, saved);
    }
  });

  it('rotates the token when it is due, and the new token works', async () => {
    assert.equal(await rotateIfDue({ home: laptop.deirHome }), 'not_due');
    const before = linkToken(laptop.deirHome)!;
    const due = Date.parse(linkStatus(laptop.deirHome).rotate_after!) + 1000;
    assert.equal(await rotateIfDue({ home: laptop.deirHome, now: due }), 'rotated');
    const after = linkToken(laptop.deirHome)!;
    assert.notEqual(after, before);
    assert.equal((await syncProjects(after)).status, 200);
    assert.equal((await syncProjects(before)).status, 401, 'the new token was used: the old one stopped');
    assert.ok(Date.parse(linkStatus(laptop.deirHome).rotate_after!) > Date.now() + 29 * 86400_000);
  });

  it('the service checks rotation on its own', async () => {
    const db = homeDb(laptop.deirHome);
    const stored = JSON.parse(db.get<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'sync:link'")!.value_json) as Record<string, unknown>;
    db.run("UPDATE settings SET value_json = ? WHERE key = 'sync:link'", JSON.stringify({ ...stored, rotate_after: new Date(Date.now() - 1000).toISOString() }));
    const before = linkToken(laptop.deirHome);
    const stop = startLinkRotation(laptop.deirHome, { firstMs: 1, everyMs: 60_000 });
    try {
      for (let i = 0; i < 100 && linkToken(laptop.deirHome) === before; i++) await sleep(20);
    } finally {
      stop();
    }
    assert.notEqual(linkToken(laptop.deirHome), before);
  });

  it('a device revoked on the server shows "unlinked by the server" and forgets the token', async () => {
    revokeDevice(linkStatus(laptop.deirHome).device_id!, sam, server.deirHome);
    assert.equal(await rotateIfDue({ home: laptop.deirHome, force: true }), 'stopped');
    const s = linkStatus(laptop.deirHome);
    assert.deepEqual([s.linked, s.state], [false, 'revoked']);
    assert.match(s.last_error ?? '', /revoked/);
    assert.equal(linkToken(laptop.deirHome), undefined);
    const r = await unlinkLaptop({ home: laptop.deirHome });
    assert.deepEqual([r.was_linked, r.told_server], [true, false]);
    assert.equal(linkStatus(laptop.deirHome).state, 'unlinked');
  });

  it('unlink tells the server, which revokes the device; offline it unlinks here only', async () => {
    await linkLaptop({ serverUrl: srv.url, code: code(), home: laptop.deirHome });
    const token = linkToken(laptop.deirHome)!;
    const r = await unlinkLaptop({ home: laptop.deirHome });
    assert.deepEqual([r.was_linked, r.told_server], [true, true]);
    assert.equal(((await (await syncProjects(token)).json()) as { error: { code: string } }).error.code, 'device_revoked');
    // Offline: the server is unreachable (its fetch fails).
    await linkLaptop({ serverUrl: srv.url, code: code(), home: laptop.deirHome });
    const offline = await unlinkLaptop({ home: laptop.deirHome, fetch: () => Promise.reject(new Error('offline')) });
    assert.deepEqual([offline.was_linked, offline.told_server], [true, false]);
    assert.equal(linkStatus(laptop.deirHome).state, 'unlinked');
  });

  it('a wrong code is refused and nothing is stored', async () => {
    await assert.rejects(linkLaptop({ serverUrl: srv.url, code: 'deir_lc_AAAA-AAAA-AAAA-AAAA', home: laptop.deirHome }), (e: unknown) => e instanceof LinkError && e.code === 'link_code_invalid');
    assert.equal(linkStatus(laptop.deirHome).state, 'unlinked');
  });

  it('the local Settings routes link, show and unlink, and never send the token', async () => {
    const token = 'local-token-0123456789abcdef';
    const office = officeApp({ home: laptop.deirHome, token });
    const call = (method: string, body?: unknown) =>
      office.request('http://127.0.0.1/api/server-link', { method, headers: { 'x-deir-token': token, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.deepEqual(await (await call('GET')).json(), { linked: false, state: 'unlinked' });
    const insecure = await call('POST', { server_url: 'http://deir.example.com', code: code() });
    assert.equal(insecure.status, 400);
    assert.equal(((await insecure.json()) as { error: { code: string } }).error.code, 'server_url_insecure');
    const linked = await call('POST', { server_url: srv.url, code: code(), device_name: 'willow-studio-mbp' });
    assert.equal(linked.status, 201);
    const text = await linked.text();
    assert.ok(!text.includes('deir_dt_'));
    assert.equal((JSON.parse(text) as { state: string }).state, 'linked');
    const shown = await (await call('GET')).text();
    assert.ok(!shown.includes('deir_dt_') && !shown.includes('token_enc'));
    const unlinked = await call('DELETE');
    assert.equal(unlinked.status, 200);
    assert.equal(((await unlinked.json()) as { told_server: boolean }).told_server, true);
  });

  it('the server has no server link of its own', async () => {
    const cookie = `deir_session=${createSession(sam, server.deirHome).token}`;
    const res = await fetch(`${srv.url}/api/server-link`, { headers: { cookie } });
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'local_mode_only');
  });

  it('deir link reads the code from stdin, never from its arguments; status and unlink', async () => {
    const asArg = await deirAsync(laptop, ['link', srv.url, code()], '');
    assert.equal(asArg.status, 64);
    assert.match(asArg.stderr, /not taken as an argument/);
    const insecure = await deirAsync(laptop, ['link', 'http://deir.example.com'], `${code()}\n`);
    assert.equal(insecure.status, 1);
    assert.match(insecure.stderr, /server_url_insecure/);
    const linked = await deirAsync(laptop, ['link', srv.url, '--name', 'willow-studio-mbp'], `${code()}\n`);
    assert.equal(linked.status, 0, linked.stderr);
    assert.match(linked.stdout, /linked to http:\/\/127\.0\.0\.1:\d+ as Sam Carter/);
    assert.ok(!linked.stdout.includes('deir_dt_'));
    const status = await deirAsync(laptop, ['link', 'status', '--json'], '');
    assert.equal((JSON.parse(status.stdout) as { state: string; device_name: string }).state, 'linked');
    const unlinked = await deirAsync(laptop, ['unlink'], '');
    assert.equal(unlinked.status, 0);
    assert.match(unlinked.stdout, /the server revoked this device/);
    assert.match((await deirAsync(laptop, ['link', 'status'], '')).stdout, /not linked/);
  });

  it('deir link and unlink refuse an agent session; status is fine', async () => {
    const env = { DEIR_AGENT: '1' };
    assert.equal((await deirAsync(laptop, ['link', srv.url], `${code()}\n`, env)).status, 3);
    assert.equal((await deirAsync(laptop, ['unlink'], '', env)).status, 3);
    assert.equal((await deirAsync(laptop, ['link', 'status'], '', env)).status, 0);
  });
});
