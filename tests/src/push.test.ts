// Phone notifications and laptop presence: the Web Push encryption and VAPID header, the push routes (signed in,
// each person their own subscriptions, server mode only), the VAPID private key never answered or logged, the
// notifier sending a new approval or a block only to those who may see it, the service worker leaving the API
// alone, the build's root files served, and the two-minute online rule.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { createLinkCode, createSession, createUser, eventStore, homeDb, authenticateDevice, redeemLinkCode, setMember } from '@deir/core';
import {
  addSubscription, encryptPayload, isOnline, notifyKindOf, ONLINE_WINDOW_MS, payloadFor, startPushNotifier, subscriptionsOf, vapidAuthorization, vapidKeys,
  type PushFetch,
} from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const base = 'http://office.test';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A browser's side of a push subscription: its key pair and auth secret, and a push service endpoint. */
function browser(n: number) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, endpoint: `https://fcm.googleapis.com/fcm/send/test-${n}`, p256dh: ecdh.getPublicKey().toString('base64url'), authB64: auth.toString('base64url') };
}
type Browser = ReturnType<typeof browser>;

/** Decrypts an aes128gcm push body as the browser would (RFC 8291). */
function decrypt(body: Buffer, b: Browser): unknown {
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const shared = b.ecdh.computeSecret(asPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, b.auth, Buffer.concat([Buffer.from('WebPush: info\0'), b.ecdh.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
  assert.equal(plain[plain.length - 1], 2, 'the last record ends with 0x02');
  return JSON.parse(plain.subarray(0, plain.length - 1).toString('utf8'));
}

/** A push service stand-in: records each post, answers with `status`. */
function pushService(status = 201) {
  const posts: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
  const send: PushFetch = async (url, init) => {
    posts.push({ url, headers: init.headers, body: init.body });
    return { status: typeof status === 'number' ? status : 201 };
  };
  return { posts, send, setStatus: (s: number) => (status = s) };
}

describe('web push crypto', () => {
  it('encrypts a payload the browser can decrypt with its own keys, and signs a VAPID header for the push service origin with ES256', () => {
    const b = browser(1);
    const body = encryptPayload({ p256dh: b.p256dh, auth: b.authB64 }, Buffer.from(JSON.stringify({ title: 'Waits on you' })));
    assert.equal(body.readUInt32BE(16), 4096);
    assert.deepEqual(decrypt(body, b), { title: 'Waits on you' });

    const sb = sandbox();
    try {
      const keys = vapidKeys(sb.deirHome);
      assert.equal(vapidKeys(sb.deirHome).publicKey, keys.publicKey, 'made once, then kept');
      const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, 'https://deir.example.com');
      const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
      assert.ok(m, header);
      assert.equal(m[4], keys.publicKey);
      const claims = JSON.parse(Buffer.from(m[2]!, 'base64url').toString()) as { aud: string; sub: string; exp: number };
      assert.equal(claims.aud, 'https://fcm.googleapis.com');
      assert.equal(claims.sub, 'https://deir.example.com');
      const raw = Buffer.from(keys.publicKey, 'base64url');
      const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
      assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3]!, 'base64url')));
    } finally {
      sb.cleanup();
    }
  });
});

describe('push routes (server mode)', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const service = pushService();
  const cookies: Record<'sam' | 'alex', string> = { sam: '', alex: '' };
  const ids: Record<'sam' | 'alex', string> = { sam: '', alex: '' };
  const logs: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn, info: console.info, write: process.stdout.write, ewrite: process.stderr.write };

  before(() => {
    sb = sandbox();
    for (const who of ['sam', 'alex'] as const) {
      const u = createUser({ name: `Sam Carter ${who}`, email: `${who}@example.com`, password: 'a-long-password-1', workspaceOwner: who === 'sam' }, sb.deirHome);
      ids[who] = u.id;
      cookies[who] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
    }
    app = officeApp({ home: sb.deirHome, mode: 'server', pushFetch: service.send });
    // Everything the server prints while these tests run, to check the private key never appears.
    const keep = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
    console.log = console.error = console.warn = console.info = keep;
    const tap = (orig: typeof process.stdout.write) =>
      function (this: NodeJS.WriteStream, chunk: unknown, ...rest: unknown[]) {
        logs.push(String(chunk));
        return (orig as (...x: unknown[]) => boolean).call(this, chunk, ...rest);
      } as typeof process.stdout.write;
    process.stdout.write = tap(originals.write);
    process.stderr.write = tap(originals.ewrite);
  });
  after(() => {
    Object.assign(console, { log: originals.log, error: originals.error, warn: originals.warn, info: originals.info });
    process.stdout.write = originals.write;
    process.stderr.write = originals.ewrite;
    sb.cleanup();
  });

  const send = (url: string, method: string, opts: { body?: unknown; cookie?: string; origin?: string } = {}) =>
    app.request(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json', origin: opts.origin ?? base, ...(opts.cookie ? { cookie: opts.cookie } : {}) },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
  const subBody = (b: Browser) => ({ endpoint: b.endpoint, keys: { p256dh: b.p256dh, auth: b.authB64 }, lang: 'en' });
  const bodies: string[] = [];
  const json = async (res: Response) => {
    const text = await res.text();
    bodies.push(text);
    return JSON.parse(text) as Record<string, unknown>;
  };

  it('needs a session on every push route, then answers the public VAPID key', async () => {
    assert.equal((await send('/api/push', 'GET')).status, 401);
    assert.equal((await send('/api/push/subscriptions', 'POST', { body: subBody(browser(9)) })).status, 401);
    assert.equal((await send('/api/push/unsubscribe', 'POST', { body: { endpoint: browser(9).endpoint } })).status, 401);
    assert.equal((await send('/api/push/test', 'POST', { body: {} })).status, 401);
    assert.equal((await send('/api/push/subscriptions', 'POST', { body: subBody(browser(9)), cookie: cookies.sam, origin: 'https://evil.example' })).status, 403, 'a write from another site');

    // Signed in: the public VAPID key, made on first use and kept.
    const res = await send('/api/push', 'GET', { cookie: cookies.sam });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.available, true);
    assert.equal(body.public_key, vapidKeys(sb.deirHome).publicKey);
    assert.equal(Buffer.from(String(body.public_key), 'base64url').length, 65);
    assert.equal(body.subscriptions, 0);
  });

  it('accepts only push service endpoints over HTTPS, and real browser keys', async () => {
    const b = browser(2);
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'not a url']) {
      const res = await send('/api/push/subscriptions', 'POST', { body: { ...subBody(b), endpoint }, cookie: cookies.sam });
      assert.equal(res.status, 400, endpoint);
    }
    const bad = await send('/api/push/subscriptions', 'POST', { body: { ...subBody(b), keys: { p256dh: 'abc', auth: b.authB64 } }, cookie: cookies.sam });
    assert.equal(bad.status, 400);
    assert.equal(subscriptionsOf(ids.sam, sb.deirHome).length, 0);
  });

  it('keeps each person to their own subscriptions, says when there is nothing to test, and drops a subscription the push service says is gone', async () => {
    const samPhone = browser(3);
    const alexPhone = browser(4);
    assert.equal((await send('/api/push/subscriptions', 'POST', { body: subBody(samPhone), cookie: cookies.sam })).status, 201);
    assert.equal((await send('/api/push/subscriptions', 'POST', { body: subBody(alexPhone), cookie: cookies.alex })).status, 201);
    assert.deepEqual(subscriptionsOf(ids.sam, sb.deirHome).map((s) => s.endpoint), [samPhone.endpoint]);
    // Alex cannot remove Sam's browser.
    assert.deepEqual(await json(await send('/api/push/unsubscribe', 'POST', { body: { endpoint: samPhone.endpoint }, cookie: cookies.alex })), { removed: false });
    assert.equal(subscriptionsOf(ids.sam, sb.deirHome).length, 1);
    // Alex's test goes to Alex's browser only.
    service.posts.length = 0;
    const res = await send('/api/push/test', 'POST', { body: {}, cookie: cookies.alex });
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { sent: 1, failed: 0 });
    assert.deepEqual(service.posts.map((p) => p.url), [alexPhone.endpoint]);
    const post = service.posts[0]!;
    assert.equal(post.headers['content-encoding'], 'aes128gcm');
    assert.match(post.headers.authorization ?? '', new RegExp(`, k=${vapidKeys(sb.deirHome).publicKey}$`));
    assert.equal((decrypt(post.body, alexPhone) as { title: string }).title, 'Test notification');
    // A browser that signs in as someone else moves to them.
    assert.equal((await send('/api/push/subscriptions', 'POST', { body: subBody(samPhone), cookie: cookies.alex })).status, 201);
    assert.equal(subscriptionsOf(ids.sam, sb.deirHome).length, 0);
    assert.equal(subscriptionsOf(ids.alex, sb.deirHome).length, 2);
    assert.deepEqual(await json(await send('/api/push/unsubscribe', 'POST', { body: { endpoint: samPhone.endpoint }, cookie: cookies.alex })), { removed: true });

    // Sam has nothing left to test; Alex's browser the push service says is gone is dropped.
    const none = await send('/api/push/test', 'POST', { body: {}, cookie: cookies.sam });
    assert.equal(none.status, 409);
    assert.equal(((await none.json()) as { error: { code: string } }).error.code, 'push_not_subscribed');
    service.setStatus(410);
    assert.deepEqual(await json(await send('/api/push/test', 'POST', { body: {}, cookie: cookies.alex })), { sent: 0, failed: 1 });
    assert.equal(subscriptionsOf(ids.alex, sb.deirHome).length, 0);
    service.setStatus(201);
  });

  it('never answers or prints the VAPID private key', async () => {
    const { d } = vapidKeys(sb.deirHome).privateJwk;
    assert.ok(d && d.length > 20);
    bodies.push(await (await send('/api/push', 'GET', { cookie: cookies.alex })).text());
    for (const text of bodies) {
      assert.ok(!text.includes(d), 'not in an answer');
      assert.ok(!/private|"d"/i.test(text), 'no private key field');
    }
    assert.ok(!logs.some((l) => l.includes(d)), 'not in the output');
  });
});

describe('push in local mode', () => {
  it('is not offered: the status says so and the writes are refused', async () => {
    const sb = sandbox();
    try {
      const token = 'local-token-0123456789abcdef';
      const app = officeApp({ home: sb.deirHome, token });
      const headers = { 'x-deir-token': token, 'content-type': 'application/json', origin: 'http://127.0.0.1:4417' };
      const status = await app.request('http://127.0.0.1:4417/api/push', { headers });
      assert.deepEqual(await status.json(), { available: false, mode: 'local' });
      for (const p of ['/api/push/subscriptions', '/api/push/unsubscribe', '/api/push/test']) {
        const res = await app.request(`http://127.0.0.1:4417${p}`, { method: 'POST', headers, body: JSON.stringify(subBodyOf(browser(5))) });
        assert.equal(res.status, 409, p);
      }
      assert.equal((await app.request('http://127.0.0.1:4417/api/devices/online', { headers })).status, 409);
    } finally {
      sb.cleanup();
    }
  });
});

const subBodyOf = (b: Browser) => ({ endpoint: b.endpoint, keys: { p256dh: b.p256dh, auth: b.authB64 } });

describe('which events notify', () => {
  it('a new approval and work handed to a human wait on you, a failed handoff and a block message are blocks; the notice names the project and feature only, in the subscriber language', () => {
    const cases: [Parameters<typeof notifyKindOf>[0], ReturnType<typeof notifyKindOf>][] = [
      [{ type: 'approval.requested', data: { id: 'a1' } }, 'waits'],
      [{ type: 'handoff', data: { to: 'human', status: 'done' } }, 'waits'],
      [{ type: 'handoff', data: { to: 'qa', status: 'done' } }, null],
      [{ type: 'handoff', data: { to: 'qa', status: 'blocked' } }, 'blocked'],
      [{ type: 'handoff', data: { status: 'failed' } }, 'blocked'],
      [{ type: 'message', data: { kind: 'block' } }, 'blocked'],
      [{ type: 'message', data: { kind: 'status' } }, null],
      [{ type: 'approval.decided', data: {} }, null],
    ];
    for (const [event, kind] of cases) assert.equal(notifyKindOf(event), kind, JSON.stringify(event));

    const en = payloadFor('waits', { type: 'approval.requested', feature: 'checkout' }, 'northwind', 'willow-studio', 'en');
    assert.deepEqual(en, { title: 'Waits on you', body: 'willow-studio · checkout: An approval waits on you.', url: '/approvals', tag: 'deir-waits-northwind-willow-studio' });
    const ar = payloadFor('blocked', { type: 'message' }, null, 'willow-studio', 'ar');
    assert.equal(ar.url, '/projects/willow-studio');
    assert.equal(ar.title, 'متوقف');
  });

  it('sends a new approval to those who may decide it, and a block to those who may read the project', async () => {
    const sb = sandbox();
    const service = pushService();
    let stop = () => undefined as void;
    try {
      const repo = initProject(sb);
      const phones = { admin: browser(10), viewer: browser(11), outsider: browser(12), approver: browser(13), owner: browser(14) };
      for (const [who, role, org] of [['admin', 'admin', 'northwind'], ['viewer', 'viewer', 'northwind'], ['outsider', 'member', 'willow'], ['approver', 'approver', 'northwind'], ['owner', 'owner', 'northwind']] as const) {
        const u = createUser({ name: `Sam Carter ${who}`, email: `${who}@example.com`, password: 'a-long-password-1' }, sb.deirHome);
        setMember(org, u.id, role, sb.deirHome);
        addSubscription(u.id, { endpoint: phones[who].endpoint, p256dh: phones[who].p256dh, auth: phones[who].authB64, origin: 'https://deir.example.com', lang: 'en' }, sb.deirHome);
      }
      const store = eventStore(repo, sb.deirHome);
      store.append({ type: 'approval.requested', actor: 'agent:backend', data: { id: 'old' } });
      stop = startPushNotifier(sb.deirHome, { everyMs: 40, send: service.send });
      const settle = () => new Promise((r) => setTimeout(r, 250));
      await settle();
      assert.equal(service.posts.length, 0, 'events from before the start are not news');
      store.append({ type: 'approval.requested', actor: 'agent:backend', feature: 'checkout', data: { id: 'a2', kind: 'budget' } });
      await settle();
      assert.deepEqual(service.posts.map((p) => p.url), [phones.owner.endpoint], 'a budget raise is for owners');
      assert.equal((decrypt(service.posts[0]!.body, phones.owner) as { body: string }).body, 'willow-studio · checkout: An approval waits on you.');
      service.posts.length = 0;
      store.append({ type: 'approval.requested', actor: 'agent:backend', feature: 'checkout', data: { id: 'a3', kind: 'G1' } });
      await settle();
      assert.deepEqual(service.posts.map((p) => p.url).sort(), [phones.owner.endpoint, phones.admin.endpoint, phones.approver.endpoint].sort(), 'gates also reach admins and approvers');
      service.posts.length = 0;
      store.append({ type: 'message', actor: 'agent:backend', data: { kind: 'block', text: 'cannot reach the database' } });
      await settle();
      assert.deepEqual(service.posts.map((p) => p.url).sort(), [phones.owner.endpoint, phones.admin.endpoint, phones.approver.endpoint, phones.viewer.endpoint].sort());
      assert.ok(!service.posts.some((p) => JSON.stringify(decrypt(p.body, Object.values(phones).find((b) => b.endpoint === p.url)!)).includes('database')), 'the message text stays on the server');
    } finally {
      stop();
      sb.cleanup();
    }
  });
});

describe('the service worker', () => {
  /** Runs the built worker's code with a fake browser and returns which requests it answers. */
  function worker() {
    const src = fs.readFileSync(path.join(ROOT, 'apps', 'web', 'src', 'pwa', 'sw.js'), 'utf8').replace("'__VERSION__'", '"test"').replace('__PRECACHE__', '["/assets/app.js"]');
    const handlers: Record<string, (e: unknown) => void> = {};
    const self = { location: { origin: 'https://deir.example.com' }, addEventListener: (type: string, fn: (e: unknown) => void) => (handlers[type] = fn), registration: {}, clients: {} };
    const caches = { open: async () => ({ match: async () => undefined, put: async () => undefined, addAll: async () => undefined }), keys: async () => [], match: async () => undefined };
    vm.runInNewContext(src, { self, caches, fetch: async () => new Response('x'), URL, Response, Promise });
    return (url: string, init: { method?: string; mode?: string; headers?: Record<string, string> } = {}) => {
      let answered = false;
      handlers.fetch!({ request: { url, method: init.method ?? 'GET', mode: init.mode ?? 'cors', headers: new Headers(init.headers ?? {}) }, respondWith: () => (answered = true) });
      return answered;
    };
  }

  it('keeps built files and the page, and leaves the API, tokens and other sites to the network', () => {
    const answers = worker();
    assert.equal(answers('https://deir.example.com/assets/index-abc.js'), true);
    assert.equal(answers('https://deir.example.com/approvals', { mode: 'navigate' }), true);
    for (const url of ['/api/approvals', '/api/events', '/api/auth/me', '/api', '/api/push/test']) {
      assert.equal(answers(`https://deir.example.com${url}`), false, url);
      assert.equal(answers(`https://deir.example.com${url}`, { mode: 'navigate' }), false, `${url} (navigate)`);
    }
    assert.equal(answers('https://deir.example.com/?token=local-token', { mode: 'navigate' }), false, 'a page with the token');
    assert.equal(answers('https://deir.example.com/assets/app.js?v=1'), false, 'a query string');
    assert.equal(answers('https://deir.example.com/assets/app.js', { headers: { 'x-deir-token': 't' } }), false, 'a token header');
    assert.equal(answers('https://deir.example.com/assets/app.js', { headers: { authorization: 'Bearer x' } }), false, 'credentials');
    assert.equal(answers('https://deir.example.com/assets/app.js', { method: 'POST' }), false, 'a write');
    assert.equal(answers('https://cdn.example.com/assets/app.js'), false, 'another site');
  });

  it('is served from the root with the manifest, behind the local Host check', async () => {
    const sb = sandbox();
    try {
      const dir = path.join(sb.dir, 'web-dist');
      writeFiles(dir, { 'index.html': '<!doctype html><title>Deir</title>', 'sw.js': 'self.addEventListener("fetch", () => {});\n', 'manifest.webmanifest': '{"name":"Deir"}\n', 'assets/app.js': '' });
      const app = officeApp({ home: sb.deirHome, token: 'local-token-0123456789abcdef', webDir: dir });
      const sw = await app.request('http://127.0.0.1:4417/sw.js');
      assert.equal(sw.status, 200);
      assert.match(sw.headers.get('content-type') ?? '', /^text\/javascript/);
      const manifest = await app.request('http://127.0.0.1:4417/manifest.webmanifest');
      assert.match(manifest.headers.get('content-type') ?? '', /^application\/manifest\+json/);
      assert.equal(((await manifest.json()) as { name: string }).name, 'Deir');
      assert.equal((await app.request('http://evil.example/sw.js')).status, 403);
      const server = officeApp({ home: sb.deirHome, mode: 'server', webDir: dir });
      assert.equal((await server.request(`${base}/sw.js`)).status, 200, 'no session needed: public code');
    } finally {
      sb.cleanup();
    }
  });

  it('the build adds the manifest, the icons and the worker (when the dashboard is built)', (t) => {
    const dist = path.join(ROOT, 'apps', 'server', 'web-dist');
    if (!fs.existsSync(path.join(dist, 'index.html'))) return t.skip('the dashboard is not built');
    const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.webmanifest'), 'utf8')) as { name: string; display: string; icons: { src: string; sizes: string; purpose: string }[] };
    assert.equal(manifest.name, 'Deir');
    assert.equal(manifest.display, 'standalone');
    for (const icon of manifest.icons) assert.ok(fs.existsSync(path.join(dist, ...icon.src.slice(1).split('/'))), icon.src);
    assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
    const index = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    assert.match(index, /<link rel="manifest" href="\/manifest\.webmanifest"/);
    assert.match(index, /<link rel="apple-touch-icon"/);
    const sw = fs.readFileSync(path.join(dist, 'sw.js'), 'utf8');
    assert.ok(!sw.includes('__PRECACHE__') && !sw.includes('__VERSION__'));
    assert.ok(!/"\/api/.test(sw), 'nothing under /api is kept');
  });
});

describe('laptops online', () => {
  it('counts a laptop online when heard from within two minutes, and lists the laptops a person may see, marks their own, and leaves revoked ones out', async () => {
    const now = Date.parse('2026-12-22T10:00:00Z');
    assert.equal(isOnline(null, now), false);
    assert.equal(isOnline('2026-12-22T09:58:30Z', now), true);
    assert.equal(isOnline(new Date(now - ONLINE_WINDOW_MS).toISOString(), now), true);
    assert.equal(isOnline(new Date(now - ONLINE_WINDOW_MS - 1000).toISOString(), now), false);
    assert.equal(isOnline('2026-12-22T10:00:20Z', now), true, 'a clock a little ahead');
    assert.equal(isOnline('2026-12-23T10:00:00Z', now), false, 'a clock far ahead');
    assert.equal(isOnline('not a time', now), false);

    const sb = sandbox();
    try {
      const sam = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, sb.deirHome);
      const alex = createUser({ name: 'Alex Carter', email: 'alex@example.com', password: 'a-long-password-1' }, sb.deirHome);
      const meta = { device_name: 'willow-studio-mbp', platform: 'darwin', deir_version: '0.1.0' };
      const samLaptop = redeemLinkCode(createLinkCode(sam.id, sb.deirHome).code, meta, sb.deirHome);
      const samOld = redeemLinkCode(createLinkCode(sam.id, sb.deirHome).code, { ...meta, device_name: 'northwind-old' }, sb.deirHome);
      redeemLinkCode(createLinkCode(alex.id, sb.deirHome).code, { ...meta, device_name: 'alex-laptop' }, sb.deirHome);
      authenticateDevice(samLaptop.token, '127.0.0.1', sb.deirHome);
      homeDb(sb.deirHome).run('UPDATE devices SET last_seen_at = ? WHERE id = ?', new Date(Date.now() - 10 * 60_000).toISOString(), samOld.device_id);
      const app = officeApp({ home: sb.deirHome, mode: 'server' });
      assert.equal((await app.request(`${base}/api/devices/online`)).status, 401);
      const list = async (who: string) => {
        const res = await app.request(`${base}/api/devices/online`, { headers: { cookie: `deir_session=${createSession(who, sb.deirHome).token}` } });
        assert.equal(res.status, 200);
        return ((await res.json()) as { window_seconds: number; devices: { name: string; mine: boolean; online: boolean }[] });
      };
      const own = await list(sam.id);
      assert.equal(own.window_seconds, 120);
      assert.deepEqual(own.devices.map((d) => [d.name, d.mine, d.online]).sort(), [['alex-laptop', false, false], ['northwind-old', true, false], ['willow-studio-mbp', true, true]]);
      assert.deepEqual((await list(alex.id)).devices.map((d) => [d.name, d.mine]), [['alex-laptop', true]], "Alex sees only Alex's laptop");
      homeDb(sb.deirHome).run('UPDATE devices SET revoked_at = ? WHERE id = ?', new Date().toISOString(), samLaptop.device_id);
      assert.ok(!(await list(sam.id)).devices.some((d) => d.name === 'willow-studio-mbp'));
    } finally {
      sb.cleanup();
    }
  });
});
