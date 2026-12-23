// Joining by invite only, and single-use reset links, in server mode. After the owner account exists there
// is no open sign-up: setup is closed and the only public route that makes an account needs a live invite.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  acceptInvite, createInvite, createResetToken, createSession, createUser, findUserByEmail, homeDb, inviteFor, listInvites, setMember,
} from '@deir/core';
import { PUBLIC_ROUTES } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const base = 'http://office.test';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('invites in core', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
    createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, sb.deirHome);
  });
  after(() => sb.cleanup());

  it('stores only a hash, works once, and a new invite voids the older one', () => {
    const first = createInvite({ email: 'Ada@Example.com', orgId: 'northwind', role: 'admin', by: 'u-sam' }, sb.deirHome);
    assert.equal(first.invite.email, 'ada@example.com');
    assert.ok(!JSON.stringify(homeDb(sb.deirHome).all('SELECT value_json FROM settings')).includes(first.token));
    const second = createInvite({ email: 'ada@example.com', orgId: 'northwind', role: 'viewer', by: 'u-sam' }, sb.deirHome);
    assert.equal(inviteFor(first.token, sb.deirHome), null, 'the older invite is void');
    assert.deepEqual(listInvites('northwind', sb.deirHome).map((i) => [i.email, i.role]), [['ada@example.com', 'viewer']]);
    const { user, membership } = acceptInvite(second.token, { name: 'Ada', password: 'ada-password-12' }, sb.deirHome);
    assert.equal(user.email, 'ada@example.com');
    assert.deepEqual([membership.orgId, membership.role], ['northwind', 'viewer']);
    assert.throws(() => acceptInvite(second.token, { name: 'Ada', password: 'ada-password-12' }, sb.deirHome), /not valid or has expired/);
    assert.deepEqual(listInvites('northwind', sb.deirHome), []);
  });

  it('refuses an email that has an account, and an expired invite', async () => {
    assert.throws(() => createInvite({ email: 'sam@example.com', orgId: 'northwind', role: 'member', by: 'u-sam' }, sb.deirHome), /has an account already/);
    const short = createInvite({ email: 'late@example.com', orgId: 'northwind', role: 'member', by: 'u-sam' }, sb.deirHome, 5);
    await sleep(20);
    assert.equal(inviteFor(short.token, sb.deirHome), null);
    assert.throws(() => acceptInvite(short.token, { name: 'Late', password: 'late-password-1' }, sb.deirHome), /not valid or has expired/);
  });
});

describe('invite-only registration through the API', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let owner = '';
  let admin = '';
  let member = '';
  let orgOwner = '';
  before(() => {
    sb = sandbox();
    initProject(sb);
    app = officeApp({ home: sb.deirHome, mode: 'server', setupToken: 'setup-token-0123456789abcdef', loginLimit: { max: 50, windowMs: 60_000 } });
  });
  after(() => sb.cleanup());

  const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const send = (url: string, method: string, body?: unknown, cookie = '') =>
    app.request(`${base}${url}`, { method, headers: { origin: base, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const tokenOf = (link: string) => new URL(link).searchParams.get('token') ?? '';

  it('lists exactly these public routes: none of them makes an account without setup or an invite', () => {
    assert.deepEqual([...PUBLIC_ROUTES].sort(), [
      'GET /api/auth/status', 'POST /api/auth/forgot', 'POST /api/auth/invite', 'POST /api/auth/join', 'POST /api/auth/login', 'POST /api/auth/logout', 'POST /api/auth/reset', 'POST /api/auth/setup',
    ]);
  });

  it('the first account is made by setup; then setup is closed and joining needs an invite', async () => {
    const setup = await send('/api/auth/setup', 'POST', { token: 'setup-token-0123456789abcdef', name: 'Sam Carter', email: 'sam@example.com', password: 'owner-password-1' });
    assert.equal(setup.status, 200);
    owner = cookieOf(setup);
    const again = await send('/api/auth/setup', 'POST', { token: 'setup-token-0123456789abcdef', name: 'Eve', email: 'eve@example.com', password: 'eve-password-12' });
    assert.equal(again.status, 409);
    for (const body of [{ name: 'Eve', email: 'eve@example.com', password: 'eve-password-12' }, { token: 'made-up-token', name: 'Eve', password: 'eve-password-12' }]) {
      const res = await send('/api/auth/join', 'POST', body);
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'invite_invalid');
    }
    assert.equal((await send('/api/auth/invite', 'POST', { token: 'made-up-token' })).status, 400);
    assert.equal((await app.request(`${base}/join`)).status, 200, 'the join page opens without a session');
  });

  it('an owner invites with any role; the link joins once with that email and role', async () => {
    const made = await send('/api/companies/northwind/invites', 'POST', { email: 'ada@example.com', role: 'admin' }, owner);
    assert.equal(made.status, 201);
    const { invite, link } = (await made.json()) as { invite: Record<string, unknown>; link: string };
    assert.match(link, /^http:\/\/office\.test\/join\?token=[\w-]{20,}$/);
    assert.equal(invite.tokenHash, undefined);
    const list = (await (await send('/api/companies/northwind/invites', 'GET', undefined, owner)).json()) as { roles: string[]; invites: { email: string; role: string }[] };
    assert.deepEqual(list.roles, ['owner', 'admin', 'approver', 'billing', 'member', 'viewer']);
    assert.deepEqual(list.invites.map((i) => [i.email, i.role]), [['ada@example.com', 'admin']]);

    const token = tokenOf(link);
    assert.deepEqual(await (await send('/api/auth/invite', 'POST', { token })).json(), {
      email: 'ada@example.com', org: 'northwind', orgName: 'Northwind', role: 'admin', expiresAt: (invite as { expiresAt: string }).expiresAt,
    });
    assert.equal((await send('/api/auth/join', 'POST', { token, name: 'Ada', password: 'short' })).status, 400, 'a weak password');
    const joined = await send('/api/auth/join', 'POST', { token, name: 'Ada', email: 'other@example.com', password: 'ada-password-12' });
    assert.equal(joined.status, 200);
    admin = cookieOf(joined);
    assert.match(admin, /^deir_session=/);
    const me = (await (await send('/api/auth/me', 'GET', undefined, admin)).json()) as { user: { email: string; roles: Record<string, string> } };
    assert.equal(me.user.email, 'ada@example.com', 'the invited email, not one sent with the form');
    assert.equal(me.user.roles.northwind, 'admin');
    assert.equal((await send('/api/auth/join', 'POST', { token, name: 'Ada', password: 'ada-password-12' })).status, 400, 'used once');
    assert.equal((await send('/api/companies/northwind/invites', 'POST', { email: 'ada@example.com', role: 'viewer' }, owner)).status, 409, 'she has an account now');
  });

  it('an admin invites but never as owner, and cannot withdraw an owner invite; members cannot invite', async () => {
    assert.equal((await send('/api/companies/northwind/invites', 'POST', { email: 'olga@example.com', role: 'owner' }, admin)).status, 403);
    const asMember = await send('/api/companies/northwind/invites', 'POST', { email: 'mo@example.com', role: 'member' }, admin);
    assert.equal(asMember.status, 201);
    const roles = (await (await send('/api/companies/northwind/invites', 'GET', undefined, admin)).json()) as { roles: string[] };
    assert.deepEqual(roles.roles, ['admin', 'approver', 'billing', 'member', 'viewer']);
    const joined = await send('/api/auth/join', 'POST', { token: tokenOf(((await asMember.json()) as { link: string }).link), name: 'Mo', password: 'mo-password-123' });
    member = cookieOf(joined);
    assert.equal((await send('/api/companies/northwind/invites', 'POST', { email: 'x@example.com', role: 'viewer' }, member)).status, 403);
    assert.equal((await send('/api/companies/northwind/invites', 'GET', undefined, member)).status, 403);

    const ownerInvite = (await (await send('/api/companies/northwind/invites', 'POST', { email: 'olga@example.com', role: 'owner' }, owner)).json()) as { invite: { id: string }; link: string };
    assert.equal((await send(`/api/companies/northwind/invites/${ownerInvite.invite.id}`, 'DELETE', undefined, admin)).status, 403);
    assert.equal((await send(`/api/companies/northwind/invites/${ownerInvite.invite.id}`, 'DELETE', undefined, owner)).status, 200);
    assert.equal((await send('/api/auth/join', 'POST', { token: tokenOf(ownerInvite.link), name: 'Olga', password: 'olga-password-1' })).status, 400, 'a withdrawn invite');
    assert.equal((await send('/api/companies/acme/invites', 'POST', { email: 'x@example.com', role: 'viewer' }, owner)).status, 404);
  });

  it('a workspace owner makes reset links; nobody else does; a new link voids the older one', async () => {
    const ada = findUserByEmail('ada@example.com', sb.deirHome);
    assert.ok(ada);
    const orgOwnerUser = createUser({ name: 'Olga', email: 'olga@example.com', password: 'olga-password-1' }, sb.deirHome);
    setMember('northwind', orgOwnerUser.id, 'owner', sb.deirHome);
    orgOwner = `deir_session=${createSession(orgOwnerUser.id, sb.deirHome).token}`;
    for (const cookie of [orgOwner, admin, member]) assert.equal((await send(`/api/users/${ada.id}/reset-link`, 'POST', undefined, cookie)).status, 403);

    const first = (await (await send(`/api/users/${ada.id}/reset-link`, 'POST', undefined, owner)).json()) as { email: string; link: string };
    assert.equal(first.email, 'ada@example.com');
    assert.match(first.link, /^http:\/\/office\.test\/reset\?token=/);
    const second = (await (await send(`/api/users/${ada.id}/reset-link`, 'POST', undefined, owner)).json()) as { link: string };
    assert.equal((await send('/api/auth/reset', 'POST', { token: tokenOf(first.link), password: 'ada-new-password' })).status, 400, 'voided by the newer link');
    assert.equal((await send('/api/auth/reset', 'POST', { token: tokenOf(second.link), password: 'ada-new-password' })).status, 200);
    assert.equal((await send('/api/auth/reset', 'POST', { token: tokenOf(second.link), password: 'ada-other-password' })).status, 400, 'used once');
    assert.equal((await send('/api/auth/me', 'GET', undefined, admin)).status, 401, 'the reset ended her sessions');
  });

  it('refuses an expired reset link', async () => {
    const reset = createResetToken('olga@example.com', sb.deirHome, 5);
    assert.ok(reset);
    await sleep(20);
    assert.equal((await send('/api/auth/reset', 'POST', { token: reset.token, password: 'olga-new-password' })).status, 400);
  });

  it('local mode has no invites', async () => {
    const local = officeApp({ home: sb.deirHome, token: 'local-token-0123456789' });
    const res = await local.request('http://127.0.0.1/api/companies/northwind/invites', { headers: { 'x-deir-token': 'local-token-0123456789' } });
    assert.equal(res.status, 409);
    assert.equal((await local.request('http://127.0.0.1/api/auth/join', { method: 'POST', headers: { 'x-deir-token': 'local-token-0123456789', origin: 'http://127.0.0.1', 'content-type': 'application/json' }, body: '{}' })).status, 404);
  });
});
