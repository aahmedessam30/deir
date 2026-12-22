// Linking laptops, the server half: one-time link codes, device tokens stored
// hashed, the token reaching the sync routes only, revoke, rotate with its grace window, the 90-day unused
// rule, rate limits that survive a restart, and who sees and revokes which devices.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  authenticateDevice, createLinkCode, createSession, createUser, DeviceAuthError, homeDb, LinkCodeInvalidError, normalizeLinkCode, redeemLinkCode,
  removeMember, rotateDeviceToken, setMember, UNUSED_TOKEN_TTL_MS, ROTATE_GRACE_MS, LINK_CODE_TTL_MS,
} from '@deir/core';
import { DEVICE_ROUTES, LINK_CODE_ROUTES, LINK_LIMIT } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const base = 'http://office.test';
const META = { device_name: 'willow-studio-mbp', platform: 'darwin', deir_version: '0.1.0' };

interface People {
  ws: string;
  owner: string;
  admin: string;
  member: string;
  other: string;
}

function people(sb: Sandbox): { ids: People; cookies: People } {
  const ids = {} as People;
  const cookies = {} as People;
  for (const who of ['ws', 'owner', 'admin', 'member', 'other'] as const) {
    const u = createUser({ name: `Sam Carter ${who}`, email: `${who}@example.com`, password: 'a-long-password-1', workspaceOwner: who === 'ws' }, sb.deirHome);
    ids[who] = u.id;
    cookies[who] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
  }
  setMember('northwind', ids.owner, 'owner', sb.deirHome);
  setMember('northwind', ids.admin, 'admin', sb.deirHome);
  setMember('northwind', ids.member, 'member', sb.deirHome);
  // "other" belongs to another organization: Northwind's owner and admin do not see their devices.
  setMember('willow', ids.other, 'member', sb.deirHome);
  return { ids, cookies };
}

const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

describe('link codes and device tokens in core', () => {
  let sb: Sandbox;
  let user = '';
  before(() => {
    sb = sandbox();
    user = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, sb.deirHome).id;
  });
  after(() => sb.cleanup());

  it('a code looks like deir_lc_XXXX-XXXX-XXXX-XXXX, is typed in any case, and works once', () => {
    const { code } = createLinkCode(user, sb.deirHome);
    assert.match(code, /^deir_lc_[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    assert.equal(normalizeLinkCode(code.toLowerCase().replace('deir_lc_', ' ')), normalizeLinkCode(code));
    const linked = redeemLinkCode(code.toLowerCase(), META, sb.deirHome);
    assert.match(linked.token, /^deir_dt_[\w-]{43}$/);
    assert.throws(() => redeemLinkCode(code, META, sb.deirHome), LinkCodeInvalidError);
  });

  it('stores only hashes: neither the code nor the token is in the database', () => {
    const { code } = createLinkCode(user, sb.deirHome);
    const { token } = redeemLinkCode(code, META, sb.deirHome);
    const dump = JSON.stringify([homeDb(sb.deirHome).all('SELECT * FROM devices'), homeDb(sb.deirHome).all('SELECT * FROM device_link_codes'), homeDb(sb.deirHome).all('SELECT * FROM settings')]);
    assert.ok(!dump.includes(token));
    assert.ok(!dump.includes(token.slice(8)));
    assert.ok(!dump.includes(normalizeLinkCode(code)));
  });

  it('an expired code is refused like a wrong one', () => {
    const t0 = Date.now();
    const { code } = createLinkCode(user, sb.deirHome, t0);
    assert.throws(() => redeemLinkCode(code, META, sb.deirHome, t0 + LINK_CODE_TTL_MS + 1), LinkCodeInvalidError);
    assert.throws(() => redeemLinkCode('deir_lc_AAAA-AAAA-AAAA-AAAA', META, sb.deirHome), LinkCodeInvalidError);
    assert.throws(() => redeemLinkCode('not a code', META, sb.deirHome), LinkCodeInvalidError);
  });

  it('a token unused for 90 days stops working', () => {
    const t0 = Date.now();
    const { code } = createLinkCode(user, sb.deirHome, t0);
    const { token } = redeemLinkCode(code, META, sb.deirHome, t0);
    authenticateDevice(token, '127.0.0.1', sb.deirHome, t0 + UNUSED_TOKEN_TTL_MS - 1000);
    // Used just now: another 90 days from here.
    authenticateDevice(token, '127.0.0.1', sb.deirHome, t0 + 2 * UNUSED_TOKEN_TTL_MS - 2000);
    assert.throws(() => authenticateDevice(token, '127.0.0.1', sb.deirHome, t0 + 3 * UNUSED_TOKEN_TTL_MS), (e: unknown) => e instanceof DeviceAuthError && e.code === 'device_token_expired');
  });

  it('a rotated token: the old one works for the grace window, or until the new one is first used', () => {
    const t0 = Date.now();
    const a = redeemLinkCode(createLinkCode(user, sb.deirHome, t0).code, META, sb.deirHome, t0);
    const r1 = rotateDeviceToken(a.device_id, sb.deirHome, t0);
    authenticateDevice(a.token, '127.0.0.1', sb.deirHome, t0 + 1000);
    assert.throws(() => authenticateDevice(a.token, '127.0.0.1', sb.deirHome, t0 + ROTATE_GRACE_MS + 1), DeviceAuthError);
    const r2 = rotateDeviceToken(a.device_id, sb.deirHome, t0 + 2000);
    authenticateDevice(r2.token, '127.0.0.1', sb.deirHome, t0 + 3000);
    assert.throws(() => authenticateDevice(r1.token, '127.0.0.1', sb.deirHome, t0 + 4000), DeviceAuthError, 'the new token was used: the old one stopped');
  });
});

describe('devices through the API (server mode)', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let ids: People;
  let cookies: People;
  before(() => {
    sb = sandbox();
    initProject(sb);
    ({ ids, cookies } = people(sb));
    app = officeApp({ home: sb.deirHome, mode: 'server' });
  });
  after(() => sb.cleanup());
  // Every test links from 127.0.0.1: the link limit is tested on its own, last.
  beforeEach(() => homeDb(sb.deirHome).run('DELETE FROM rate_limits'));

  const send = (url: string, method: string, opts: { body?: unknown; cookie?: string; token?: string; origin?: boolean; ip?: string } = {}) =>
    app.request(`${base}${url}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(opts.origin === false ? {} : { origin: base }),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });

  const newCode = async (cookie: string) => {
    const res = await send('/api/devices/link-codes', 'POST', { body: {}, cookie });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { code: string; expires_at: string };
    assert.ok(Date.parse(body.expires_at) - Date.now() <= LINK_CODE_TTL_MS);
    return body.code;
  };
  // A laptop calls without Origin or cookie.
  const link = (code: string) => send('/api/devices/link', 'POST', { body: { code, ...META }, origin: false });
  const linkAs = async (who: keyof People) => {
    const res = await link(await newCode(cookies[who]));
    assert.equal(res.status, 201);
    return (await res.json()) as { device_id: string; token: string; server_id: string; user: { id: string; name: string }; rotate_after: string };
  };

  it('lists the device routes and the link route apart from the sign-in routes', () => {
    assert.deepEqual([...DEVICE_ROUTES].sort(), ['GET /api/sync/projects', 'GET /api/sync/pull', 'GET /api/sync/stream', 'POST /api/devices/heartbeat', 'POST /api/devices/rotate', 'POST /api/devices/unlink', 'POST /api/sync/push']);
    assert.deepEqual([...LINK_CODE_ROUTES], ['POST /api/devices/link']);
  });

  it('a link code needs a session, and links that user once', async () => {
    assert.equal((await send('/api/devices/link-codes', 'POST', { body: {} })).status, 401);
    const code = await newCode(cookies.member);
    const res = await link(code);
    assert.equal(res.status, 201);
    const body = (await res.json()) as { token: string; user: { id: string; name: string }; server_id: string; rotate_after: string };
    assert.deepEqual(body.user, { id: ids.member, name: 'Sam Carter member' });
    assert.match(body.server_id, /^srv-/);
    assert.ok(Date.parse(body.rotate_after) > Date.now() + 29 * 86400_000);
    const again = await link(code);
    assert.equal(again.status, 400);
    assert.equal(await errorCode(again), 'link_code_invalid');
    const wrong = await link('deir_lc_AAAA-BBBB-CCCC-DDDD');
    assert.equal(wrong.status, 400);
    assert.equal(await errorCode(wrong), 'link_code_invalid');
  });

  it('at most 5 open link codes per person', async () => {
    for (let i = 0; i < 5; i++) await newCode(cookies.other);
    const res = await send('/api/devices/link-codes', 'POST', { body: {}, cookie: cookies.other });
    assert.equal(res.status, 429);
    assert.equal(await errorCode(res), 'too_many_link_codes');
    homeDb(sb.deirHome).run('DELETE FROM device_link_codes WHERE user_id = ?', ids.other);
  });

  it('a device token reaches the sync routes, and is refused on every dashboard route', async () => {
    const { token } = await linkAs('member');
    const projects = await send('/api/sync/projects', 'GET', { token, origin: false });
    assert.equal(projects.status, 200);
    assert.deepEqual(((await projects.json()) as { projects: unknown[] }).projects, [{ org: 'northwind', id: 'willow-studio', name: 'Willow Studio', role: 'member' }]);
    for (const [method, url] of [['GET', '/api/devices'], ['GET', '/api/home'], ['GET', '/api/auth/me'], ['POST', '/api/devices/link-codes'], ['GET', '/api/approvals'], ['GET', '/api/health']]) {
      const res = await send(url!, method!, { token, ...(method === 'POST' ? { body: {} } : {}) });
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.equal(await errorCode(res), 'device_token_not_allowed');
    }
  });

  it('a session cookie is refused on the sync routes, and a missing or wrong token too', async () => {
    const cookieOnly = await send('/api/sync/projects', 'GET', { cookie: cookies.member });
    assert.equal(cookieOnly.status, 401);
    assert.equal(await errorCode(cookieOnly), 'device_token_required');
    const { token } = await linkAs('member');
    const both = await send('/api/sync/projects', 'GET', { cookie: cookies.member, token });
    assert.equal(both.status, 401, 'a cookie next to the token is refused too');
    const wrong = await send('/api/sync/projects', 'GET', { token: 'deir_dt_' + 'x'.repeat(43) });
    assert.equal(wrong.status, 401);
    assert.equal(await errorCode(wrong), 'device_token_invalid');
  });

  it('a viewer of a project does not get it to sync', async () => {
    setMember('northwind', ids.other, 'viewer', sb.deirHome);
    try {
      const { token } = await linkAs('other');
      const res = await send('/api/sync/projects', 'GET', { token });
      assert.deepEqual(((await res.json()) as { projects: unknown[] }).projects, []);
    } finally {
      removeMember('northwind', ids.other, sb.deirHome);
    }
  });

  it('rotate: the new token works; the old one stops once the new one is used', async () => {
    const first = await linkAs('member');
    const res = await send('/api/devices/rotate', 'POST', { token: first.token, body: {}, origin: false });
    assert.equal(res.status, 200);
    const { token, rotate_after } = (await res.json()) as { token: string; rotate_after: string };
    assert.notEqual(token, first.token);
    assert.ok(Date.parse(rotate_after) > Date.now());
    assert.equal((await send('/api/sync/projects', 'GET', { token: first.token })).status, 200, 'still in its grace window');
    assert.equal((await send('/api/sync/projects', 'GET', { token })).status, 200);
    const old = await send('/api/sync/projects', 'GET', { token: first.token });
    assert.equal(old.status, 401);
    assert.equal(await errorCode(old), 'device_token_invalid');
  });

  it('revoke stops the token at once; unlink revokes the calling device', async () => {
    const a = await linkAs('member');
    assert.equal((await send(`/api/devices/${a.device_id}`, 'DELETE', { cookie: cookies.member })).status, 204);
    const res = await send('/api/sync/projects', 'GET', { token: a.token });
    assert.equal(res.status, 401);
    assert.equal(await errorCode(res), 'device_revoked');
    const b = await linkAs('member');
    assert.equal((await send('/api/devices/unlink', 'POST', { token: b.token, body: {}, origin: false })).status, 204);
    assert.equal(await errorCode(await send('/api/devices/rotate', 'POST', { token: b.token, body: {} })), 'device_revoked');
  });

  it('who sees and revokes which devices', async () => {
    const ws = await linkAs('ws');
    const owner = await linkAs('owner');
    const admin = await linkAs('admin');
    const member = await linkAs('member');
    const other = await linkAs('other');
    const seen = async (who: keyof People) => {
      const res = await send('/api/devices', 'GET', { cookie: cookies[who] });
      assert.equal(res.status, 200);
      const devices = ((await res.json()) as { devices: Record<string, unknown>[] }).devices;
      for (const d of devices) {
        assert.deepEqual(Object.keys(d).sort(), ['created_at', 'deir_version', 'id', 'last_ip', 'last_seen_at', 'name', 'platform', 'revoked_at', 'user'], 'no token or hash leaves the server');
      }
      return new Set(devices.map((d) => d.id as string));
    };
    const all = [ws, owner, admin, member, other].map((d) => d.device_id);
    const wsSees = await seen('ws');
    for (const id of all) assert.ok(wsSees.has(id), 'the workspace owner sees every device');
    const adminSees = await seen('admin');
    assert.ok(!adminSees.has(owner.device_id), "an admin does not see an owner's devices (ranked above them)");
    for (const who of ['owner', 'admin'] as const) {
      const s = await seen(who);
      for (const id of (who === 'owner' ? [owner, admin, member] : [admin, member]).map((d) => d.device_id)) assert.ok(s.has(id), `${who} sees Northwind's devices up to their own rank`);
      assert.ok(!s.has(other.device_id), `${who} does not see another organization's member`);
      assert.ok(!s.has(ws.device_id), `${who} does not see the workspace owner's devices (not a Northwind member)`);
    }
    const memberSees = await seen('member');
    assert.ok(memberSees.has(member.device_id));
    for (const id of [ws, owner, admin, other].map((d) => d.device_id)) assert.ok(!memberSees.has(id), 'a member sees only their own');
    // A member cannot revoke someone else's device (it is not even named); an admin can revoke a member's.
    const refused = await send(`/api/devices/${owner.device_id}`, 'DELETE', { cookie: cookies.member });
    assert.equal(refused.status, 404);
    assert.equal(await errorCode(refused), 'device_not_found');
    assert.equal((await send(`/api/devices/${other.device_id}`, 'DELETE', { cookie: cookies.admin })).status, 404);
    const upward = await send(`/api/devices/${owner.device_id}`, 'DELETE', { cookie: cookies.admin });
    assert.equal(upward.status, 404, "an admin cannot revoke an owner's device");
    assert.equal(await errorCode(upward), 'device_not_found');
    assert.equal((await send('/api/sync/projects', 'GET', { token: owner.token })).status, 200, 'still linked');
    assert.equal((await send(`/api/devices/${member.device_id}`, 'DELETE', { cookie: cookies.admin })).status, 204);
    assert.equal((await send(`/api/devices/${other.device_id}`, 'DELETE', { cookie: cookies.ws })).status, 204);
    assert.equal(await errorCode(await send('/api/sync/projects', 'GET', { token: member.token })), 'device_revoked');
    // Writes from the dashboard still need its Origin.
    assert.equal((await send(`/api/devices/${owner.device_id}`, 'DELETE', { cookie: cookies.owner, origin: false })).status, 403);
  });

  it('records when and from where a device was last seen', async () => {
    const d = await linkAs('member');
    await send('/api/sync/projects', 'GET', { token: d.token });
    const res = await send('/api/devices', 'GET', { cookie: cookies.member });
    const row = ((await res.json()) as { devices: { id: string; last_seen_at: string | null; last_ip: string | null; name: string; platform: string }[] }).devices.find((x) => x.id === d.device_id)!;
    assert.ok(row.last_seen_at);
    assert.ok(row.last_ip);
    assert.deepEqual([row.name, row.platform], ['willow-studio-mbp', 'darwin']);
  });

  it('link code checks are rate-limited per address, and the limit survives a restart', async () => {
    homeDb(sb.deirHome).run('DELETE FROM rate_limits');
    for (let i = 0; i < LINK_LIMIT.max; i++) assert.equal((await link('deir_lc_AAAA-AAAA-AAAA-AAA' + (i % 10))).status, 400);
    const limited = await link(await newCode(cookies.admin));
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    const restarted = officeApp({ home: sb.deirHome, mode: 'server' });
    const res = await restarted.request(`${base}/api/devices/link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'deir_lc_AAAA-AAAA-AAAA-AAAA', ...META }) });
    assert.equal(res.status, 429);
    homeDb(sb.deirHome).run('DELETE FROM rate_limits');
  });

  it('refuses a body that is not text', async () => {
    const res = await send('/api/devices/link', 'POST', { body: { code: 42, device_name: 'x' }, origin: false });
    assert.equal(res.status, 400);
  });
});

describe('devices in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const token = 'local-token-0123456789abcdef';
  before(() => {
    sb = sandbox();
    app = officeApp({ home: sb.deirHome, token });
  });
  after(() => sb.cleanup());

  it('a laptop is not a server: the device and link routes answer 409', async () => {
    for (const [method, url] of [['POST', '/api/devices/link'], ['POST', '/api/devices/rotate'], ['GET', '/api/sync/projects'], ['GET', '/api/devices'], ['POST', '/api/devices/link-codes']]) {
      const res = await app.request(`http://127.0.0.1${url}`, { method: method!, headers: { 'x-deir-token': token, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
      assert.equal(res.status, 409, `${method} ${url}`);
    }
  });
});
