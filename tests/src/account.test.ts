// The signed-in person's own account: profile, password change, sessions, sign out, and forgot/reset
// with single-use reset tokens. Core functions, office routes (server mode), the CLI and the guard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import {
  authenticate, homeDb, changePassword, consumeResetToken, createResetToken, createSession, createUser, decideToolCall,
  listSessionsOf, revokeSession, sessionUser, updateProfile, type Mailer,
} from '@deir/core';
import { deir, sandbox, type Sandbox } from './helpers.js';

describe('accounts: profile, password, sessions, reset (core)', () => {
  let sb: Sandbox;
  let monaId = '';
  before(() => {
    sb = sandbox();
    monaId = createUser({ name: 'Mona', email: 'mona@example.com', password: 'mona-password-1' }, sb.deirHome).id;
    createUser({ name: 'Sami', email: 'sami@example.com', password: 'sami-password-1' }, sb.deirHome);
  });
  after(() => sb.cleanup());
  const mona = () => ({ id: monaId });

  it('updates name, email and avatar; email stays unique; bad avatar paths are refused', () => {
    const id = mona()?.id ?? '';
    const u = updateProfile(id, { name: ' Mona A. ', email: 'Mona@New.Example.com', avatar: 'avatars/mona.png' }, sb.deirHome);
    assert.deepEqual([u.name, u.email, u.avatar], ['Mona A.', 'mona@new.example.com', 'avatars/mona.png']);
    assert.throws(() => updateProfile(id, { email: 'sami@example.com' }, sb.deirHome), /already exists/);
    for (const bad of ['../etc/passwd.png', '/abs/me.png', 'javascript:alert(1)', 'avatars/me.svg']) {
      assert.throws(() => updateProfile(id, { avatar: bad }, sb.deirHome), /avatar/, bad);
    }
    assert.equal(updateProfile(id, { avatar: '' }, sb.deirHome).avatar, undefined);
  });

  it('changing the password needs the current one and keeps only the current session', () => {
    const id = mona()?.id ?? '';
    const keep = createSession(id, sb.deirHome).token;
    const other = createSession(id, sb.deirHome).token;
    assert.throws(() => changePassword(id, 'wrong-password-x', 'mona-password-2', sb.deirHome, keep), /current password is wrong/);
    changePassword(id, 'mona-password-1', 'mona-password-2', sb.deirHome, keep);
    assert.equal(sessionUser(keep, sb.deirHome)?.id, id);
    assert.equal(sessionUser(other, sb.deirHome), null);
    assert.ok(authenticate('mona@new.example.com', 'mona-password-2', sb.deirHome));
  });

  it('lists own sessions and revokes one by id', () => {
    const id = mona()?.id ?? '';
    const s1 = createSession(id, sb.deirHome, undefined, { userAgent: 'Firefox' });
    const list = listSessionsOf(id, sb.deirHome, s1.token);
    assert.ok(list.find((s) => s.id === s1.session.id)?.current);
    assert.equal(list.find((s) => s.id === s1.session.id)?.userAgent, 'Firefox');
    assert.ok(!JSON.stringify(list).includes(s1.session.tokenHash), 'no token hashes in lists');
    const sami = authenticate('sami@example.com', 'sami-password-1', sb.deirHome);
    assert.equal(revokeSession(sami?.id ?? '', s1.session.id, sb.deirHome), false, 'not your session');
    assert.equal(revokeSession(id, s1.session.id, sb.deirHome), true);
    assert.equal(sessionUser(s1.token, sb.deirHome), null);
  });

  it('reset tokens: hashed at rest, single use, expire, a newer one replaces an older one', () => {
    assert.equal(createResetToken('nobody@example.com', sb.deirHome), null);
    const first = createResetToken('sami@example.com', sb.deirHome);
    const second = createResetToken('sami@example.com', sb.deirHome);
    assert.ok(first && second);
    const raw = JSON.stringify(homeDb(sb.deirHome).all('SELECT value_json FROM settings'));
    assert.ok(!raw.includes(second.token), 'only the hash is stored');
    // Windows has no POSIX modes (node reports 0o666); there the file sits in the user's own profile folder.
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(sb.deirHome, 'deir.db')).mode & 0o777, 0o600);
    assert.ok(Date.parse(second.expiresAt) - Date.now() <= 30 * 60 * 1000 + 1000);
    assert.throws(() => consumeResetToken(first.token, 'sami-password-2', sb.deirHome), /not valid or has expired/);
    const session = createSession(second.user.id, sb.deirHome).token;
    assert.throws(() => consumeResetToken(second.token, 'short', sb.deirHome), /at least/);
    consumeResetToken(second.token, 'sami-password-2', sb.deirHome);
    assert.ok(authenticate('sami@example.com', 'sami-password-2', sb.deirHome));
    assert.equal(sessionUser(session, sb.deirHome), null, 'a reset ends every session');
    assert.throws(() => consumeResetToken(second.token, 'sami-password-3', sb.deirHome), /not valid/, 'single use');
    const expired = createResetToken('sami@example.com', sb.deirHome, -1);
    assert.throws(() => consumeResetToken(expired?.token ?? '', 'sami-password-3', sb.deirHome), /expired/);
  });
});

describe('office: account routes (server mode)', () => {
  let sb: Sandbox;
  const base = 'http://office.test';
  const sent: string[] = [];
  const mailer: Mailer = {
    delivers: true,
    async sendPasswordReset(_to, link) {
      sent.push(link);
    },
  };
  before(() => {
    sb = sandbox();
    createUser({ name: 'Owner', email: 'owner@example.com', password: 'owner-password-1', workspaceOwner: true }, sb.deirHome);
  });
  after(() => sb.cleanup());

  const app = (withMailer = false) => officeApp({ home: sb.deirHome, mode: 'server', loginLimit: { max: 5, windowMs: 60_000 }, ...(withMailer ? { mailer } : {}) });
  const req = (method: string, body?: unknown, cookie = '') => ({
    method,
    headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const login = async (a: ReturnType<typeof app>, password = 'owner-password-1', ua = 'test') => {
    const res = await a.request(`${base}/api/auth/login`, { ...req('POST', { email: 'owner@example.com', password }), headers: { 'content-type': 'application/json', origin: base, 'user-agent': ua } });
    assert.equal(res.status, 200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  it('serves the placeholder pages; forgot and reset without a login, profile behind it', async () => {
    const a = app();
    assert.equal((await a.request(`${base}/forgot`)).status, 200);
    assert.equal((await a.request(`${base}/reset?token=x`)).status, 200);
    assert.equal((await a.request(`${base}/profile`)).status, 302);
    const cookie = await login(a);
    assert.match(await (await a.request(`${base}/profile`, { headers: { cookie } })).text(), /Change password/);
  });

  it('reads and updates the profile', async () => {
    const a = app();
    const cookie = await login(a);
    const me = (await (await a.request(`${base}/api/me/profile`, { headers: { cookie } })).json()) as { user: { email: string; passwordHash?: string }; workspaceOwner: boolean };
    assert.deepEqual([me.user.email, me.workspaceOwner, me.user.passwordHash], ['owner@example.com', true, undefined]);
    const up = await a.request(`${base}/api/me/profile`, req('PATCH', { name: 'Sam', avatar: 'avatars/a.png' }, cookie));
    assert.equal(up.status, 200);
    assert.equal(((await up.json()) as { user: { name: string } }).user.name, 'Sam');
    assert.equal((await a.request(`${base}/api/me/profile`, req('PATCH', { avatar: '../x.png' }, cookie))).status, 400);
    assert.equal((await a.request(`${base}/api/me/profile`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })).status, 403, 'Origin check');
  });

  it('changes the password with the current one; other sessions end, this one stays', async () => {
    const a = app();
    const cookie = await login(a, 'owner-password-1', 'laptop');
    const other = await login(a, 'owner-password-1', 'phone');
    assert.equal((await a.request(`${base}/api/me/password`, req('POST', { current: 'nope-nope-nope', password: 'owner-password-2' }, cookie))).status, 403);
    assert.equal((await a.request(`${base}/api/me/password`, req('POST', { current: 'owner-password-1', password: 'short' }, cookie))).status, 400);
    assert.equal((await a.request(`${base}/api/me/password`, req('POST', { current: 'owner-password-1', password: 'owner-password-2' }, cookie))).status, 200);
    assert.equal((await a.request(`${base}/api/me/profile`, { headers: { cookie } })).status, 200);
    assert.equal((await a.request(`${base}/api/me/profile`, { headers: { cookie: other } })).status, 401);
  });

  it('lists and revokes own sessions; sign out everywhere else; sign out', async () => {
    const a = app();
    const cookie = await login(a, 'owner-password-2', 'laptop');
    const phone = await login(a, 'owner-password-2', 'phone');
    const list = (await (await a.request(`${base}/api/me/sessions`, { headers: { cookie } })).json()) as { sessions: { id: string; userAgent?: string; current: boolean }[] };
    const phoneSession = list.sessions.find((s) => s.userAgent === 'phone');
    assert.ok(phoneSession && !phoneSession.current);
    assert.ok(list.sessions.find((s) => s.userAgent === 'laptop')?.current);
    assert.equal((await a.request(`${base}/api/me/sessions/${phoneSession.id}`, req('DELETE', undefined, cookie))).status, 200);
    assert.equal((await a.request(`${base}/api/me/profile`, { headers: { cookie: phone } })).status, 401);
    assert.equal((await a.request(`${base}/api/me/sessions/s-unknown`, req('DELETE', undefined, cookie))).status, 404);
    const tablet = await login(a, 'owner-password-2', 'tablet');
    assert.equal((await a.request(`${base}/api/me/sessions`, req('DELETE', undefined, cookie))).status, 200);
    assert.equal((await a.request(`${base}/api/me/profile`, { headers: { cookie: tablet } })).status, 401);
    assert.equal((await a.request(`${base}/api/auth/logout`, req('POST', {}, cookie))).status, 200);
    assert.equal((await a.request(`${base}/api/me/profile`, { headers: { cookie } })).status, 401);
  });

  it('forgot: same answer for any email; with a mailer, a link that resets once', async () => {
    const plain = await app().request(`${base}/api/auth/forgot`, req('POST', { email: 'owner@example.com' }));
    assert.equal(plain.status, 202);
    assert.match(((await plain.json()) as { message: string }).message, /deir user reset-link/);
    const a = app(true);
    const known = await a.request(`${base}/api/auth/forgot`, req('POST', { email: 'owner@example.com' }));
    const unknown = await a.request(`${base}/api/auth/forgot`, req('POST', { email: 'ghost@example.com' }));
    assert.deepEqual([known.status, unknown.status], [202, 202]);
    assert.equal(((await known.json()) as { message: string }).message, ((await unknown.json()) as { message: string }).message);
    assert.equal(sent.length, 1);
    const token = new URL(sent[0] ?? '').searchParams.get('token') ?? '';
    assert.match(sent[0] ?? '', /^http:\/\/office\.test\/reset\?token=/);
    assert.equal((await a.request(`${base}/api/auth/reset`, req('POST', { token: 'bogus', password: 'owner-password-3' }))).status, 400);
    assert.equal((await a.request(`${base}/api/auth/reset`, req('POST', { token, password: 'owner-password-3' }))).status, 200);
    assert.equal((await a.request(`${base}/api/auth/reset`, req('POST', { token, password: 'owner-password-4' }))).status, 400, 'single use');
    await login(a, 'owner-password-3');
  });

  it('local mode has no accounts: the account routes answer 409', async () => {
    const token = 'local-token-0123456789';
    const local = officeApp({ home: sb.deirHome, token });
    const res = await local.request('http://127.0.0.1/api/me/profile', { headers: { 'x-deir-token': token } });
    assert.equal(res.status, 409);
  });
});

describe('CLI and guard: reset links', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
    createUser({ name: 'Sara', email: 'sara@example.com', password: 'sara-password-1' }, sb.deirHome);
  });
  after(() => sb.cleanup());

  it('deir user reset-link prints a single-use link for a human at a terminal', () => {
    const r = deir(sb, ['user', 'reset-link', 'sara@example.com', '--base-url', 'https://office.example.com/'], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    const link = r.stdout.match(/https:\/\/office\.example\.com\/reset\?token=([\w-]+)/);
    assert.ok(link?.[1]);
    consumeResetToken(link[1], 'sara-password-2', sb.deirHome);
    assert.equal(deir(sb, ['user', 'reset-link', 'nobody@example.com'], { cwd: sb.dir }).status, 64);
    const agent = deir(sb, ['user', 'reset-link', 'sara@example.com'], { cwd: sb.dir, env: { CLAUDECODE: '1' } });
    assert.equal(agent.status, 3);
  });

  it('the guard blocks agents from reset links, profile and session commands, and the resets file', () => {
    const bash = (command: string) => decideToolCall({ tool_name: 'Bash', tool_input: { command } });
    for (const cmd of ['deir user reset-link sara@example.com', 'node main.js user sessions --email a@b.co', 'cat ~/.deir/auth/resets.json']) assert.ok(bash(cmd), cmd);
    assert.ok(decideToolCall({ tool_name: 'Read', tool_input: { file_path: '/home/a/.deir/auth/resets.json' } }));
  });
});
