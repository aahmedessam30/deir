import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import { startServer } from '@deir/server';
import {
  ACTIONS, homeDb, can, createSession, createUser, decideToolCall, hashPassword, listApprovals, listMembers,
  localPrincipal, principalFor, ROLES, roleAllows, sessionUser, setMember, setPassword, verifyPassword, type Action,
  type Principal, type Role,
} from '@deir/core';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

describe('passwords', () => {
  it('hashes with scrypt and a random salt, and verifies', () => {
    const h1 = hashPassword('correct horse battery');
    const h2 = hashPassword('correct horse battery');
    assert.match(h1, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    assert.notEqual(h1, h2, 'a fresh salt each time');
    assert.ok(verifyPassword('correct horse battery', h1));
    assert.ok(verifyPassword('correct horse battery', h2));
    assert.equal(verifyPassword('wrong horse battery', h1), false);
    assert.equal(verifyPassword('correct horse battery', 'scrypt$garbage'), false);
    assert.equal(verifyPassword('correct horse battery', ''), false);
  });
});

describe('roles', () => {
  const matrix: Record<Role, Action[]> = {
    viewer: ['read'],
    member: ['read', 'request_approval', 'edit_project'],
    billing: ['read', 'manage_budget'],
    approver: ['read', 'request_approval', 'edit_project', 'decide_gate'],
    admin: ['read', 'request_approval', 'edit_project', 'decide_gate', 'decide_approval', 'swap_capability', 'change_sync', 'invite_members', 'see_team_devices'],
    owner: [...ACTIONS],
  };
  it('each role allows exactly its actions', () => {
    for (const role of ROLES) {
      for (const action of ACTIONS) assert.equal(roleAllows(role, action), matrix[role].includes(action), `${role} ${action}`);
    }
  });

  it('applies per organization; non-members can do nothing; the workspace owner owns all', () => {
    const p: Principal = { id: 'u-1', name: 'Mona', workspaceOwner: false, roles: { northwind: 'admin', 'sinai-soft': 'viewer' } };
    assert.ok(can(p, 'decide_approval', 'northwind'));
    assert.equal(can(p, 'decide_approval', 'sinai-soft'), false);
    assert.ok(can(p, 'read', 'sinai-soft'));
    assert.equal(can(p, 'read', 'acme'), false);
    assert.equal(can(null, 'read', 'northwind'), false);
    assert.ok(can(localPrincipal(), 'manage_org', 'anything'));
  });
});

describe('accounts in DEIR_HOME/auth', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('stores users with a hash only, and sessions as hashes', () => {
    const u = createUser({ name: 'Owner', email: 'Owner@Example.com', password: 'a-long-password-1' }, sb.deirHome);
    assert.equal(u.email, 'owner@example.com');
    const stored = () => JSON.stringify(homeDb(sb.deirHome).all('SELECT value_json FROM settings'));
    assert.ok(!stored().includes('a-long-password-1'));
    const { token } = createSession(u.id, sb.deirHome);
    assert.equal(sessionUser(token, sb.deirHome)?.id, u.id);
    assert.ok(!stored().includes(token));
    assert.throws(() => createUser({ name: 'x', email: 'owner@example.com', password: 'another-password' }, sb.deirHome), /already exists/);
    assert.throws(() => createUser({ name: 'x', email: 'short@example.com', password: 'short' }, sb.deirHome), /at least/);
    setPassword(u.id, 'a-new-long-password', sb.deirHome);
    assert.equal(sessionUser(token, sb.deirHome), null, 'a password change ends sessions');
  });
});

describe('office modes and permissions', () => {
  let sb: Sandbox;
  let repo: string;
  const token = 'local-token-0123456789';
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'contact-form', '--title', 'Spec'], { cwd: repo });
  });
  after(() => sb.cleanup());

  const server = (setupToken?: string) =>
    officeApp({ home: sb.deirHome, mode: 'server', pollMs: 20, ...(setupToken ? { setupToken } : {}), loginLimit: { max: 3, windowMs: 60_000 } });
  const post = (_path: string, body: unknown, extra: Record<string, string> = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, ...extra },
    body: JSON.stringify(body),
  });
  const cookieOf = (res: Response): string => {
    const set = res.headers.get('set-cookie') ?? '';
    return set.split(';')[0] ?? '';
  };

  it('local mode works with the token only, as the workspace owner', async () => {
    const app = officeApp({ home: sb.deirHome, token });
    const res = await app.request('http://127.0.0.1/api/auth/me', { headers: { 'x-deir-token': token } });
    assert.equal(res.status, 200);
    const me = (await res.json()) as { mode: string; user: Principal };
    assert.equal(me.mode, 'local');
    assert.equal(me.user.workspaceOwner, true);
    assert.equal((await app.request('http://127.0.0.1/api/auth/me')).status, 403);
    assert.equal((await app.request('http://127.0.0.1/api/companies/northwind/members', { headers: { 'x-deir-token': token } })).status, 200);
  });

  it('local mode refuses to listen beyond this machine', async () => {
    await assert.rejects(startServer({ home: sb.deirHome, port: 0, host: '0.0.0.0' }), /--mode server/);
  });

  it('server mode refuses the API without a session, and sends pages to setup or login', async () => {
    const app = server();
    assert.equal((await app.request(`${base}/api/companies`)).status, 401);
    assert.equal((await app.request(`${base}/api/approvals`, { headers: { 'x-deir-token': token } })).status, 401, 'the local token means nothing here');
    const page = await app.request(`${base}/`);
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/setup');
  });

  it('setup needs the one-time token, works once, and only while no users exist', async () => {
    const app = server('setup-token-abcdef0123456789');
    const form = { name: 'Sam', email: 'owner@example.com', password: 'owner-password-1' };
    assert.equal((await app.request(`${base}/api/auth/setup`, post('/api/auth/setup', { ...form, token: 'wrong' }))).status, 403);
    assert.equal((await app.request(`${base}/api/auth/setup`, post('', { ...form, token: 'setup-token-abcdef0123456789' }, { origin: 'http://evil.example' }))).status, 403, 'Origin check');
    const ok = await app.request(`${base}/api/auth/setup`, post('', { ...form, token: 'setup-token-abcdef0123456789' }));
    assert.equal(ok.status, 200);
    const set = ok.headers.get('set-cookie') ?? '';
    assert.match(set, /deir_session=/);
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    assert.doesNotMatch(set, /Secure/, 'plain http: no Secure flag');
    const again = await app.request(`${base}/api/auth/setup`, post('', { ...form, email: 'second@example.com', token: 'setup-token-abcdef0123456789' }));
    assert.equal(again.status, 409);
    const fresh = await server('another-setup-token-0123456789').request(`${base}/api/auth/setup`, post('', { ...form, email: 'third@example.com', token: 'another-setup-token-0123456789' }));
    assert.equal(fresh.status, 409, 'setup is closed for good once a user exists');
    // The setup account is the workspace owner and sees everything.
    const me = (await (await app.request(`${base}/api/auth/me`, { headers: { cookie: cookieOf(ok) } })).json()) as { user: Principal };
    assert.equal(me.user.workspaceOwner, true);
  });

  it('logs in with email and password, marks the cookie Secure behind https, and logs out', async () => {
    const app = officeApp({ home: sb.deirHome, mode: 'server', trustProxy: true });
    const login = await app.request(`${base}/api/auth/login`, post('', { email: 'OWNER@example.com', password: 'owner-password-1' }, { 'x-forwarded-proto': 'https', origin: 'https://office.test' }));
    assert.equal(login.status, 200);
    assert.match(login.headers.get('set-cookie') ?? '', /Secure/);
    const cookie = cookieOf(login);
    assert.equal((await app.request(`${base}/api/companies`, { headers: { cookie } })).status, 200);
    const out = await app.request(`${base}/api/auth/logout`, post('', {}, { cookie, 'x-forwarded-proto': 'https', origin: 'https://office.test' }));
    assert.equal(out.status, 200);
    assert.equal((await app.request(`${base}/api/companies`, { headers: { cookie } })).status, 401);
  });

  it('rate-limits failed logins in memory', async () => {
    const app = server();
    for (let i = 0; i < 3; i++) {
      assert.equal((await app.request(`${base}/api/auth/login`, post('', { email: 'owner@example.com', password: 'wrong-password-x' }))).status, 401);
    }
    const blocked = await app.request(`${base}/api/auth/login`, post('', { email: 'owner@example.com', password: 'owner-password-1' }));
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });

  it('a member cannot decide an approval; an admin can, and the log records who', async () => {
    const member = createUser({ name: 'Mo', email: 'member@example.com', password: 'member-password-1' }, sb.deirHome);
    const admin = createUser({ name: 'Ada', email: 'admin@example.com', password: 'admin-password-1' }, sb.deirHome);
    setMember('northwind', member.id, 'member', sb.deirHome);
    setMember('northwind', admin.id, 'admin', sb.deirHome);
    const app = server();
    const login = async (email: string, password: string) => cookieOf(await app.request(`${base}/api/auth/login`, post('', { email, password })));
    const [a] = listApprovals(repo, { status: 'pending' });
    assert.ok(a);

    const memberCookie = await login('member@example.com', 'member-password-1');
    const list = (await (await app.request(`${base}/api/approvals?status=pending`, { headers: { cookie: memberCookie } })).json()) as { id: string; canDecide: boolean }[];
    assert.equal(list.find((x) => x.id === a.id)?.canDecide, false);
    const denied = await app.request(`${base}/api/approvals/${a.id}/decide`, post('', { decision: 'approve' }, { cookie: memberCookie }));
    assert.equal(denied.status, 403);
    assert.equal(listApprovals(repo).find((x) => x.id === a.id)?.status, 'pending');
    const swap = await app.request(`${base}/api/companies/northwind/projects/willow-studio/capabilities/docs/swap`, post('', { skill: 'x' }, { cookie: memberCookie }));
    assert.equal(swap.status, 403, 'members cannot swap skills');

    const adminCookie = await login('admin@example.com', 'admin-password-1');
    const ok = await app.request(`${base}/api/approvals/${a.id}/decide`, post('', { decision: 'approve' }, { cookie: adminCookie }));
    assert.equal(ok.status, 200);
    const decided = listApprovals(repo).find((x) => x.id === a.id);
    assert.equal(decided?.status, 'approved');
    assert.equal(decided?.source, 'dashboard');
    assert.equal(decided?.decided_by, admin.id);
  });

  it('only owners manage members; outsiders see nothing of the organization', async () => {
    const outsider = createUser({ name: 'Out', email: 'out@example.com', password: 'outsider-password' }, sb.deirHome);
    const orgOwner = createUser({ name: 'Olga', email: 'orgowner@example.com', password: 'org-owner-password' }, sb.deirHome);
    setMember('northwind', orgOwner.id, 'owner', sb.deirHome);
    const app = server();
    const login = async (email: string, password: string) => cookieOf(await app.request(`${base}/api/auth/login`, post('', { email, password })));
    const addViewer = (cookie: string) => app.request(`${base}/api/companies/northwind/members`, post('', { email: 'out@example.com', role: 'viewer' }, { cookie }));

    const adminCookie = await login('admin@example.com', 'admin-password-1');
    assert.equal((await addViewer(adminCookie)).status, 403, 'admins cannot manage members');
    const outCookie = await login('out@example.com', 'outsider-password');
    assert.equal((await app.request(`${base}/api/companies/northwind`, { headers: { cookie: outCookie } })).status, 403);
    assert.deepEqual(await (await app.request(`${base}/api/companies`, { headers: { cookie: outCookie } })).json(), []);

    const ownerCookie = await login('orgowner@example.com', 'org-owner-password');
    assert.equal((await addViewer(ownerCookie)).status, 200);
    assert.equal(listMembers('northwind', sb.deirHome).find((m) => m.userId === outsider.id)?.role, 'viewer');
    assert.equal((await app.request(`${base}/api/companies/northwind`, { headers: { cookie: outCookie } })).status, 200, 'a viewer reads');
    const del = await app.request(`${base}/api/companies/northwind/members/${outsider.id}`, { method: 'DELETE', headers: { cookie: ownerCookie, origin: base } });
    assert.equal(del.status, 200);
    assert.equal(principalFor(outsider.id, sb.deirHome)?.roles.northwind, undefined);
  });
});

describe('CLI and guard for accounts', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
    initProject(sb);
  });
  after(() => sb.cleanup());

  it('deir user add, member add and member list work for a human at a terminal', () => {
    const add = deir(sb, ['user', 'add', '--email', 'sara@example.com', '--name', 'Sara'], { cwd: sb.dir, input: 'sara-password-1\n' });
    assert.equal(add.status, 0, add.stderr);
    assert.equal(deir(sb, ['member', 'add', '--org', 'northwind', '--email', 'sara@example.com', '--role', 'approver'], { cwd: sb.dir }).status, 0);
    const list = JSON.parse(deir(sb, ['member', 'list', '--org', 'northwind', '--json'], { cwd: sb.dir }).stdout) as { members: { email: string; role: string }[] };
    assert.deepEqual(list.members.map((m) => [m.email, m.role]), [['sara@example.com', 'approver']]);
    assert.equal(deir(sb, ['member', 'add', '--org', 'northwind', '--email', 'sara@example.com', '--role', 'boss'], { cwd: sb.dir }).status, 64);
    assert.equal(deir(sb, ['member', 'remove', '--org', 'northwind', '--email', 'sara@example.com'], { cwd: sb.dir }).status, 0);
  });

  it('refuses inside an agent session', () => {
    const r = deir(sb, ['user', 'add', '--email', 'bot@example.com'], { cwd: sb.dir, input: 'bot-password-123\n', env: { CLAUDECODE: '1' } });
    assert.equal(r.status, 3);
    assert.match(r.stderr, /human at a terminal/);
  });

  it('the guard blocks agents running deir user/member or touching DEIR_HOME/auth', () => {
    // A feature branch, so a plain commit is not judged by the branch this checkout happens to be on.
    const bash = (command: string) => decideToolCall({ tool_name: 'Bash', tool_input: { command } }, { branchAt: () => 'feat/team-form' });
    for (const cmd of [
      'deir user add --email me@example.com',
      'npx deir user passwd --email a@b.co',
      'node packages/cli/dist/main.js member add --org northwind --email a@b.co --role owner',
      '"C:/deir/main.js" member remove --org x --email a@b.co',
      'deir user list',
      'cat ~/.deir/auth/users.json',
      'echo {} > $DEIR_HOME/auth/members.json',
    ]) assert.ok(bash(cmd), cmd);
    for (const cmd of ['deir feature new "Add user list page"', 'git commit -m "member add form"', 'deir approval list']) assert.equal(bash(cmd), null, cmd);
    for (const tool of ['Read', 'Write', 'Edit']) {
      assert.ok(decideToolCall({ tool_name: tool, tool_input: { file_path: '/home/a/.deir/auth/sessions.json' } }), tool);
    }
    assert.ok(decideToolCall({ tool_name: 'Write', tool_input: { file_path: 'D:\\deir-home\\auth\\users.json' } }));
  });
});
