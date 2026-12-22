// The laptop's heartbeat: POST /api/devices/heartbeat (device token only, no body, rate-limited) records when
// the laptop was last heard from, so the two-minute online rule flips; the runner beats once a minute, backs
// off on errors, and sends nothing more once the server refuses its token. A real server app runs in this
// process (server mode, its own DEIR_HOME) on a loopback port; the laptop is a second DEIR_HOME.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createLinkCode, createSession, createUser, homeDb, linkLaptop, linkStatus, linkToken, revokeDevice, unlinkLaptop } from '@deir/core';
import {
  createServerApp, Heartbeat, HEARTBEAT_LIMIT, HEARTBEAT_MS, HttpSyncTransport, ONLINE_WINDOW_MS, TransportError, type HeartbeatTransport, type ServerApp,
} from '@deir/server';
import { sandbox, type Sandbox } from './helpers.js';

const PORT = 4621;
const url = `http://127.0.0.1:${PORT}`;

/** Timers that fire only when the test says so. */
function fakeTimers() {
  const pending: { fn: () => void; ms: number }[] = [];
  const waits: number[] = [];
  return {
    waits,
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      pending.push(t);
      waits.push(ms);
      return t;
    },
    clearTimer: (t: unknown) => {
      const i = pending.indexOf(t as (typeof pending)[number]);
      if (i >= 0) pending.splice(i, 1);
    },
    /** Fires the next timer and waits until the beat it started has scheduled the one after. */
    async fire(): Promise<void> {
      const t = pending.shift();
      assert.ok(t, 'a timer is pending');
      const before = waits.length;
      t.fn();
      for (let i = 0; i < 200 && waits.length === before; i++) await new Promise((r) => setTimeout(r, 5));
    },
  };
}

/** Counts the calls, failing the next `fail` of them with `error`. */
class CountingTransport implements HeartbeatTransport {
  calls = 0;
  fail: TransportError[] = [];
  constructor(readonly inner: HeartbeatTransport) {}
  async heartbeat(): Promise<void> {
    this.calls++;
    const e = this.fail.shift();
    if (e) throw e;
    return this.inner.heartbeat();
  }
}

describe('the laptop heartbeat', () => {
  let server: Sandbox;
  let laptop: Sandbox;
  let app: ServerApp;
  let srv: http.Server;
  let sam = '';
  const lastSeen = (id: string) => homeDb(server.deirHome).get<{ last_seen_at: string | null; last_ip: string | null }>('SELECT last_seen_at, last_ip FROM devices WHERE id = ?', id)!;
  const setLastSeen = (id: string, msAgo: number) => homeDb(server.deirHome).run('UPDATE devices SET last_seen_at = ? WHERE id = ?', new Date(Date.now() - msAgo).toISOString(), id);
  const online = async (): Promise<boolean> => {
    const res = await fetch(`${url}/api/devices/online`, { headers: { cookie: `deir_session=${createSession(sam, server.deirHome).token}` } });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { devices: { name: string; online: boolean }[] };
    return body.devices.find((d) => d.name === 'willow-studio-mbp')!.online;
  };
  const link = async () => {
    if (linkStatus(laptop.deirHome).linked) await unlinkLaptop({ home: laptop.deirHome });
    await linkLaptop({ serverUrl: url, code: createLinkCode(sam, server.deirHome).code, deviceName: 'willow-studio-mbp', home: laptop.deirHome });
    return linkStatus(laptop.deirHome).device_id!;
  };
  const http_ = () => new HttpSyncTransport(url, () => linkToken(laptop.deirHome));

  before(async () => {
    server = sandbox();
    sam = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, server.deirHome).id;
    app = await createServerApp({ home: server.deirHome, mode: 'server' });
    srv = http.createServer(app.handler);
    await new Promise<void>((resolve) => srv.listen(PORT, '127.0.0.1', resolve));
    laptop = sandbox();
  });
  after(async () => {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    await app.close();
    laptop.cleanup();
    server.cleanup();
  });

  it('a beat updates last_seen_at and last_ip, and the dot flips at the two-minute rule', async () => {
    const device = await link();
    setLastSeen(device, 10 * 60_000);
    assert.equal(await online(), false);
    const r = await new Heartbeat(laptop.deirHome).beat();
    assert.deepEqual(r, { outcome: 'sent', delayMs: HEARTBEAT_MS });
    const seen = lastSeen(device);
    assert.ok(Date.now() - Date.parse(seen.last_seen_at!) < 5_000);
    assert.equal(seen.last_ip, '127.0.0.1');
    assert.equal(await online(), true);
    setLastSeen(device, ONLINE_WINDOW_MS - 5_000);
    assert.equal(await online(), true);
    setLastSeen(device, ONLINE_WINDOW_MS + 5_000);
    assert.equal(await online(), false);
  });

  it('takes the device token only: no session cookie, no token, no body needed', async () => {
    const cookie = { cookie: `deir_session=${createSession(sam, server.deirHome).token}` };
    const byCookie = await fetch(`${url}/api/devices/heartbeat`, { method: 'POST', headers: cookie });
    assert.equal(byCookie.status, 401);
    assert.equal(((await byCookie.json()) as { error: { code: string } }).error.code, 'device_token_required');
    assert.equal((await fetch(`${url}/api/devices/heartbeat`, { method: 'POST' })).status, 401);
    const byToken = await fetch(`${url}/api/devices/heartbeat`, { method: 'POST', headers: { authorization: `Bearer ${linkToken(laptop.deirHome)}` } });
    assert.equal(byToken.status, 204);
  });

  it('is rate-limited per device', async () => {
    const t = http_();
    let refused: TransportError | undefined;
    for (let i = 0; i <= HEARTBEAT_LIMIT.max && !refused; i++) {
      try {
        await t.heartbeat();
      } catch (e) {
        refused = e as TransportError;
      }
    }
    try {
      assert.equal(refused?.status, 429);
      assert.ok(refused.retryAfter && refused.retryAfter > 0);
      // The runner waits for the Retry-After. A second may tick between the two answers on a slow machine.
      const r = await new Heartbeat(laptop.deirHome).beat();
      assert.equal(r.outcome, 'retry');
      assert.ok(r.delayMs <= refused.retryAfter * 1000 && r.delayMs >= (refused.retryAfter - 2) * 1000, `waited ${r.delayMs} ms`);
    } finally {
      homeDb(server.deirHome).run('DELETE FROM rate_limits');
    }
  });

  it('beats every 60 seconds, backs off on errors, and sends nothing while not linked', async () => {
    const timers = fakeTimers();
    const transport = new CountingTransport(http_());
    const hb = new Heartbeat(laptop.deirHome, { transport, random: () => 0.5, setTimer: timers.setTimer, clearTimer: timers.clearTimer }).start();
    try {
      assert.deepEqual(timers.waits, [0], 'the first beat waits on a timer, not on start');
      assert.equal(transport.calls, 0);
      await timers.fire();
      await timers.fire();
      assert.equal(transport.calls, 2);
      transport.fail.push(new TransportError(0, 'server_unreachable', 'cannot reach the server (test)'), new TransportError(503, 'http_503', 'the server answered 503'));
      await timers.fire();
      await timers.fire();
      await timers.fire();
      assert.deepEqual(timers.waits, [0, HEARTBEAT_MS, HEARTBEAT_MS, HEARTBEAT_MS, 2 * HEARTBEAT_MS, HEARTBEAT_MS]);
      await unlinkLaptop({ home: laptop.deirHome });
      const calls = transport.calls;
      await timers.fire();
      await timers.fire();
      assert.equal(transport.calls, calls, 'an unlinked laptop sends nothing');
    } finally {
      hb.stop();
    }
  });

  it('a revoked token stops the link, and nothing more is sent', async () => {
    const device = await link();
    const timers = fakeTimers();
    const transport = new CountingTransport(http_());
    const hb = new Heartbeat(laptop.deirHome, { transport, setTimer: timers.setTimer, clearTimer: timers.clearTimer }).start();
    try {
      await timers.fire();
      assert.equal(transport.calls, 1);
      revokeDevice(device, sam, server.deirHome);
      const r = await new Heartbeat(laptop.deirHome, { transport }).beat();
      assert.equal(r.outcome, 'stopped');
      assert.equal(linkStatus(laptop.deirHome).linked, false);
      assert.notEqual(linkStatus(laptop.deirHome).state, 'unlinked', 'the link shows it was stopped by the server');
      const calls = transport.calls;
      for (let i = 0; i < 3; i++) await timers.fire();
      assert.equal(transport.calls, calls);
    } finally {
      hb.stop();
    }
  });
});
