// Push notifications in local mode, for phones paired with "deir share": a phone subscribes for itself (its
// subscription is kept under the phone), only to a known push service; this computer's browser cannot; the
// owner sends a test to one phone from Settings; the notifier sends new approvals and blocks to the paired
// phones only, naming the project and feature only, and drops a revoked phone's subscriptions; the VAPID
// private key is never answered; and "deir share --keep" makes the office share by itself, on the same
// port, telling a changed address, until it is stopped.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import { after, before, describe, it } from 'node:test';
import { clearShareState, createPairingCode, ensureShareCert, eventStore, homeDb, listPhones, PHONE_UNUSED_TTL_MS, readShareState, redeemPairingCode, revokePhone, setShareKeep, shareKeep } from '@deir/core';
import { addSubscription, deliver, livePhones, phoneHolder, startPushNotifier, startShareKeeper, startShareListener, subscriptionsOf, vapidKeys, type PushFetch, type RunningShare } from '@deir/server';
import { officeApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

/** A browser's side of a push subscription. */
function browser(n: number, host = 'fcm.googleapis.com') {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, endpoint: `https://${host}/fcm/send/local-${n}`, p256dh: ecdh.getPublicKey().toString('base64url'), authB64: auth.toString('base64url') };
}
type Browser = ReturnType<typeof browser>;
const subBody = (b: Browser) => ({ endpoint: b.endpoint, keys: { p256dh: b.p256dh, auth: b.authB64 }, lang: 'en' });

/** Decrypts an aes128gcm push body as the browser would (RFC 8291). */
function decrypt(body: Buffer, b: Browser): Record<string, unknown> {
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', b.ecdh.computeSecret(asPublic), b.auth, Buffer.concat([Buffer.from('WebPush: info\0'), b.ecdh.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.length - 1).toString('utf8')) as Record<string, unknown>;
}

function pushService() {
  const posts: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
  const send: PushFetch = async (url, init) => {
    posts.push({ url, headers: init.headers, body: init.body });
    return { status: 201 };
  };
  return { posts, send };
}

/** An https request to the share listener. */
function call(port: number, method: string, path: string, opts: { headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string; json: unknown }> {
  const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        rejectUnauthorized: false,
        agent: false,
        headers: { host: `127.0.0.1:${port}`, ...(body ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}), ...(opts.headers ?? {}) },
      },
      (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => {
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = text;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

const code = (r: { json: unknown }) => (r.json as { error?: { code?: string } } | null)?.error?.code;
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

describe('local push: a paired phone', () => {
  let sb: Sandbox;
  let share: RunningShare;
  let port: number;
  const service = pushService();
  const bodies: string[] = [];
  const TOKEN = 'local-push-owner-token-0123456789';

  /** Pairs a phone on the listener; its cookie and id. */
  async function pair(name: string): Promise<{ cookie: string; id: string }> {
    const { code: pairing } = createPairingCode(sb.deirHome);
    const r = await call(port, 'POST', '/api/share/pair', { body: { code: pairing, name }, headers: { origin: `https://127.0.0.1:${port}` } });
    assert.equal(r.status, 201);
    return { cookie: String(r.headers['set-cookie']).split(';')[0]!, id: (r.json as { phone: { id: string } }).phone.id };
  }
  const write = (cookie: string, path: string, body: unknown) => call(port, 'POST', path, { headers: { cookie, origin: `https://127.0.0.1:${port}` }, body });

  before(async () => {
    sb = sandbox();
    const cert = ensureShareCert(sb.deirHome, ['127.0.0.1']);
    share = await startShareListener({ home: sb.deirHome, binds: [{ address: '127.0.0.1', cert: cert.cert, key: cert.key }], port: 0, webDir: null, pushFetch: service.send });
    port = share.port;
  });
  after(async () => {
    await share.close();
    sb.cleanup();
  });

  it('subscribes for itself, kept under the phone', async () => {
    const phone = await pair('Sam Carter phone');
    const status = await call(port, 'GET', '/api/push', { headers: { cookie: phone.cookie } });
    bodies.push(status.text);
    const s = status.json as { available: boolean; mode: string; phone: boolean; public_key: string; subscriptions: number };
    assert.deepEqual([s.available, s.mode, s.phone, s.subscriptions], [true, 'local', true, 0]);
    assert.equal(s.public_key, vapidKeys(sb.deirHome).publicKey, 'the keys made on this computer');
    const b = browser(1);
    const r = await write(phone.cookie, '/api/push/subscriptions', subBody(b));
    bodies.push(r.text);
    assert.equal(r.status, 201);
    assert.deepEqual(subscriptionsOf(phoneHolder(phone.id), sb.deirHome).map((x) => [x.endpoint, x.origin]), [[b.endpoint, `https://127.0.0.1:${port}`]]);
    const test = await write(phone.cookie, '/api/push/test', {});
    assert.deepEqual(test.json, { sent: 1, failed: 0 });
    assert.equal(service.posts.at(-1)?.url, b.endpoint);
    assert.equal(decrypt(service.posts.at(-1)!.body, b).title, 'Test notification');
  });

  it('refuses an unpaired browser and endpoints that are not a known push service', async () => {
    assert.equal(code(await call(port, 'GET', '/api/push')), 'phone_not_paired');
    assert.equal(code(await call(port, 'POST', '/api/push/subscriptions', { headers: { origin: `https://127.0.0.1:${port}` }, body: subBody(browser(2)) })), 'phone_not_paired');
    const phone = await pair('Willow tablet');
    for (const endpoint of ['https://evil.example.com/push', 'http://fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com:8443/fcm/send/x', 'https://127.0.0.1/push', 'https://fcm.googleapis.com.evil.example.com/x']) {
      const r = await write(phone.cookie, '/api/push/subscriptions', { ...subBody(browser(3)), endpoint });
      assert.equal(code(r), 'push_endpoint_refused', endpoint);
    }
    assert.equal(subscriptionsOf(phoneHolder(phone.id), sb.deirHome).length, 0);
    assert.equal(code(await call(port, 'POST', '/api/share/phones/ph-000000/test', { headers: { cookie: phone.cookie, origin: `https://127.0.0.1:${port}` }, body: {} })), 'phone_not_allowed', 'the owner route stays on the computer');
  });

  it('lets the owner on this computer see which phones have notifications and test one; not subscribe this browser', async () => {
    const app = officeApp({ home: sb.deirHome, token: TOKEN, pushFetch: service.send });
    const h = { 'x-deir-token': TOKEN, 'content-type': 'application/json', origin: 'http://127.0.0.1:4417' };
    const r = await app.request('http://127.0.0.1:4417/api/share', { headers: h });
    const text = await r.text();
    bodies.push(text);
    const phones = (JSON.parse(text) as { phones: Array<{ id: string; name: string; notifications: boolean }> }).phones;
    const sam = phones.find((p) => p.name === 'Sam Carter phone')!;
    const willow = phones.find((p) => p.name === 'Willow tablet')!;
    assert.deepEqual([sam.notifications, willow.notifications], [true, false]);
    const before = service.posts.length;
    const sent = await app.request(`http://127.0.0.1:4417/api/share/phones/${sam.id}/test`, { method: 'POST', headers: h, body: '{}' });
    assert.deepEqual(await sent.json(), { sent: 1, failed: 0 });
    assert.equal(service.posts.length, before + 1);
    const off = await app.request(`http://127.0.0.1:4417/api/share/phones/${willow.id}/test`, { method: 'POST', headers: h, body: '{}' });
    assert.equal(((await off.json()) as { error: { code: string } }).error.code, 'push_not_subscribed');
    const own = await app.request('http://127.0.0.1:4417/api/push/subscriptions', { method: 'POST', headers: h, body: JSON.stringify(subBody(browser(4))) });
    assert.equal(((await own.json()) as { error: { code: string } }).error.code, 'push_phone_only');
    assert.deepEqual(await (await app.request('http://127.0.0.1:4417/api/push', { headers: h })).json(), { available: false, mode: 'local' });
  });

  it('a revoked phone loses push at once', async () => {
    const app = officeApp({ home: sb.deirHome, token: TOKEN, pushFetch: service.send });
    const h = { 'x-deir-token': TOKEN };
    const sam = listPhones(sb.deirHome).find((p) => p.name === 'Sam Carter phone')!;
    assert.equal((await app.request(`http://127.0.0.1:4417/api/share/phones/${sam.id}`, { method: 'DELETE', headers: h })).status, 204);
    assert.equal(subscriptionsOf(phoneHolder(sam.id), sb.deirHome).length, 0);
    const r = await app.request(`http://127.0.0.1:4417/api/share/phones/${sam.id}/test`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 404);
  });

  it('never answers the VAPID private key', () => {
    const { d } = vapidKeys(sb.deirHome).privateJwk;
    assert.ok(d && d.length > 20);
    for (const text of bodies) {
      assert.ok(!text.includes(d), 'not in an answer');
      assert.ok(!/private|"d"/i.test(text), 'no private key field');
    }
  });
});

describe('local push: the notifier', () => {
  it('sends new approvals and blocks to paired phones only, names the project and feature only, and drops a revoked phone', async () => {
    const sb = sandbox();
    const service = pushService();
    let stop = () => undefined as void;
    try {
      const repo = initProject(sb);
      const kept = redeemPairingCode(createPairingCode(sb.deirHome).code, 'Sam Carter phone', '192.168.1.40', sb.deirHome).phone;
      const gone = redeemPairingCode(createPairingCode(sb.deirHome).code, 'Old tablet', '192.168.1.41', sb.deirHome).phone;
      const phones = { kept: browser(10), gone: browser(11, 'web.push.apple.com') };
      for (const [p, b] of [[kept, phones.kept], [gone, phones.gone]] as const) {
        addSubscription(phoneHolder(p.id), { endpoint: b.endpoint, p256dh: b.p256dh, auth: b.authB64, origin: 'https://192.168.1.20:4419', lang: 'en' }, sb.deirHome);
      }
      const store = eventStore(repo, sb.deirHome);
      store.append({ type: 'approval.requested', actor: 'agent:backend', data: { id: 'old' } });
      stop = startPushNotifier(sb.deirHome, { everyMs: 40, send: service.send, mode: 'local' });
      await settle();
      assert.equal(service.posts.length, 0, 'events from before the start are not news');
      store.append({ type: 'approval.requested', actor: 'agent:backend', feature: 'checkout', data: { id: 'a2', summary: 'run the migration on the orders table' } });
      await settle();
      assert.deepEqual(service.posts.map((p) => p.url).sort(), [phones.kept.endpoint, phones.gone.endpoint].sort());
      const shown = decrypt(service.posts.find((p) => p.url === phones.kept.endpoint)!.body, phones.kept);
      assert.deepEqual(shown, { title: 'Waits on you', body: 'willow-studio · checkout: An approval waits on you.', url: '/approvals', tag: 'deir-waits-northwind-willow-studio' });

      revokePhone(gone.id, sb.deirHome);
      service.posts.length = 0;
      store.append({ type: 'message', actor: 'agent:backend', data: { kind: 'block', text: 'cannot reach the database at db.internal' } });
      await settle();
      assert.deepEqual(service.posts.map((p) => p.url), [phones.kept.endpoint], 'the revoked phone gets nothing');
      assert.ok(!JSON.stringify(decrypt(service.posts[0]!.body, phones.kept)).includes('database'), 'the message text stays on this computer');
      assert.equal(subscriptionsOf(phoneHolder(gone.id), sb.deirHome).length, 0, 'its subscription is dropped');
    } finally {
      stop();
      sb.cleanup();
    }
  });
});

describe('local push: the 30-day rule', () => {
  it('a notification that reaches a phone counts as use, so a push-only phone stays paired', async () => {
    const sb = sandbox();
    try {
      const DAY = 86_400_000;
      const phone = redeemPairingCode(createPairingCode(sb.deirHome).code, 'Sam Carter phone', '192.168.1.40', sb.deirHome).phone;
      const b = browser(20, 'web.push.apple.com');
      addSubscription(phoneHolder(phone.id), { endpoint: b.endpoint, p256dh: b.p256dh, auth: b.authB64, origin: 'https://laptop.example.ts.net:4419', lang: 'en' }, sb.deirHome);
      const lastOpened = new Date(Date.now() - 29 * DAY).toISOString();
      homeDb(sb.deirHome).run('UPDATE share_phones SET last_seen_at = ? WHERE id = ?', lastOpened, phone.id);
      const in2days = Date.now() + 2 * DAY;
      assert.deepEqual(livePhones(sb.deirHome, in2days), [], 'without a push it would be unpaired in 2 days');

      const failing: PushFetch = async () => ({ status: 500 });
      await deliver(phoneHolder(phone.id), () => ({ title: 'Waits on you', body: 'willow-studio: An approval waits on you.', url: '/approvals', tag: 't' }), sb.deirHome, failing);
      assert.deepEqual(livePhones(sb.deirHome, in2days), [], 'a push that did not arrive is not use');

      const service = pushService();
      const r = await deliver(phoneHolder(phone.id), () => ({ title: 'Waits on you', body: 'willow-studio: An approval waits on you.', url: '/approvals', tag: 't' }), sb.deirHome, service.send);
      assert.deepEqual(r, { sent: 1, failed: 0 });
      assert.deepEqual(livePhones(sb.deirHome, in2days), [phone.id], 'still paired after the 30 days from its last opening');
      assert.ok(livePhones(sb.deirHome, Date.now() + PHONE_UNUSED_TTL_MS + DAY).length === 0, 'unused after that, it still goes');
    } finally {
      sb.cleanup();
    }
  });
});

describe('local push: deir share --keep', () => {
  it('keeps sharing on Tailscale only, like deir share, unless --lan asked for the home network', async () => {
    const sb = sandbox();
    const PORT = 4708;
    let stop: () => Promise<void> = async () => undefined;
    try {
      // Two loopback addresses every system has (macOS has no 127.0.0.2): one stands in for the tailnet, one
      // for the home network.
      const addresses = () => [{ kind: 'lan' as const, host: '::1' }, { kind: 'tailscale' as const, host: '127.0.0.1' }];
      setShareKeep({ port: PORT, tailscale: true }, sb.deirHome);
      stop = startShareKeeper(sb.deirHome, { everyMs: 30, retryMs: 30, webDir: null, addresses, tailscale: async () => null });
      for (let i = 0; i < 100 && !readShareState(sb.deirHome); i++) await settle(30);
      assert.deepEqual(readShareState(sb.deirHome)?.addresses.map((a) => a.kind), ['tailscale'], 'not on the home network');
      await stop();
      clearShareState(sb.deirHome);
      setShareKeep({ port: PORT, tailscale: true, lan: true }, sb.deirHome);
      stop = startShareKeeper(sb.deirHome, { everyMs: 30, retryMs: 30, webDir: null, addresses, tailscale: async () => null });
      for (let i = 0; i < 100 && !readShareState(sb.deirHome); i++) await settle(30);
      assert.deepEqual(readShareState(sb.deirHome)?.addresses.map((a) => a.kind).sort(), ['lan', 'tailscale'], '--lan adds the home network');
    } finally {
      await stop();
      sb.cleanup();
    }
  });

  it('shares from the office on the kept port, tells a changed address, and stops for good when stopped', async () => {
    const sb = sandbox();
    const PORT = 4707;
    let stop: () => Promise<void> = async () => undefined;
    try {
      setShareKeep({ port: PORT, tailscale: false, last_hosts: ['192.168.1.20'] }, sb.deirHome);
      stop = startShareKeeper(sb.deirHome, { everyMs: 30, retryMs: 30, webDir: null, addresses: () => [{ kind: 'lan', host: '127.0.0.1' }] });
      for (let i = 0; i < 100 && !readShareState(sb.deirHome); i++) await settle(30);
      const state = readShareState(sb.deirHome);
      assert.equal(state?.by, 'office');
      assert.equal(state?.port, PORT);
      assert.deepEqual(state?.moved_from, ['192.168.1.20']);
      assert.deepEqual(shareKeep(sb.deirHome)?.last_hosts, ['127.0.0.1'], 'the new address is remembered');
      assert.equal((await call(PORT, 'GET', '/api/health')).status, 200);
      assert.equal(code(await call(PORT, 'GET', '/api/home')), 'phone_not_paired', 'paired phones only');

      clearShareState(sb.deirHome); // "deir share stop", or Stop on the /share page
      for (let i = 0; i < 100 && shareKeep(sb.deirHome); i++) await settle(30);
      assert.equal(shareKeep(sb.deirHome), null, 'keeping is turned off');
      await assert.rejects(call(PORT, 'GET', '/api/health'), 'the listener is closed');
    } finally {
      await stop();
      sb.cleanup();
    }
  });
});
