// Opening the local office on a phone: pairing codes (single use, 5 minutes), phone tokens (stored hashed,
// revocable), the share listener (https, its own addresses only, only while it runs, phones only, on the
// phone routes only), the owner's /share routes, the QR encoder, the commands (humans only) and the guard.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  authenticatePhone, checkCommand, createCompany, createPairingCode, decideToolCall, encodeQr, ensureShareCert, formatBits, homeDb, listPhones, MAX_OPEN_PAIRING_CODES,
  PAIRING_TTL_MS, PairingCodeInvalidError, PhoneAuthError, PHONE_UNUSED_TTL_MS, qrRows, qrTerminal, QrTooLongError, readPreferences, readQrCodewords, readShareState, redeemPairingCode,
  findTailscale, revokePhone, rsRemainder, setTailscaleConsent, shareAddresses, tailscaleCertificate, tailscaleConsent, versionBits, writeShareState,
} from '@deir/core';
import { API_ROUTES, localToken, PAIR_ROUTES, PHONE_PUSH_ROUTES, PHONE_ROUTES, SHARE_OWNER_ROUTES, startShareListener, type RunningShare } from '@deir/server';
import { officeApp } from './office-app.js';
import { deir, sandbox, type Sandbox } from './helpers.js';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

describe('share: pairing codes and phone tokens', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('a pairing code works once', () => {
    const { code } = createPairingCode(sb.deirHome);
    const { phone, token } = redeemPairingCode(code, 'Sam phone', '192.168.1.20', sb.deirHome);
    assert.equal(phone.name, 'Sam phone');
    assert.match(token, /^deir_pt_/);
    assert.throws(() => redeemPairingCode(code, 'Second', '192.168.1.21', sb.deirHome), PairingCodeInvalidError);
    revokePhone(phone.id, sb.deirHome);
  });

  it('a pairing code expires after 5 minutes', () => {
    const now = Date.now();
    const { code, expires_at } = createPairingCode(sb.deirHome, now);
    assert.equal(Date.parse(expires_at), now + PAIRING_TTL_MS);
    assert.throws(() => redeemPairingCode(code, 'Late', '192.168.1.20', sb.deirHome, now + PAIRING_TTL_MS), PairingCodeInvalidError);
  });

  it('refuses wrong codes, and keeps only the newest few open', () => {
    assert.throws(() => redeemPairingCode('', 'x', 'ip', sb.deirHome), PairingCodeInvalidError);
    assert.throws(() => redeemPairingCode('0123456789ABCDEFGHJK', 'x', 'ip', sb.deirHome), PairingCodeInvalidError);
    const codes = Array.from({ length: MAX_OPEN_PAIRING_CODES + 1 }, (_, i) => createPairingCode(sb.deirHome, Date.now() + i).code);
    assert.equal(homeDb(sb.deirHome).get<{ n: number }>('SELECT count(*) AS n FROM share_pairing_codes')!.n, MAX_OPEN_PAIRING_CODES);
    assert.throws(() => redeemPairingCode(codes[0]!, 'Oldest', 'ip', sb.deirHome), PairingCodeInvalidError);
    const { phone } = redeemPairingCode(codes.at(-1)!, 'Newest', 'ip', sb.deirHome);
    revokePhone(phone.id, sb.deirHome);
  });

  it('stores codes and tokens as sha256 only', () => {
    const { code } = createPairingCode(sb.deirHome, Date.now() + 2 * 60 * 60 * 1000);
    const db = homeDb(sb.deirHome);
    const codes = db.all<{ code_hash: string }>('SELECT code_hash FROM share_pairing_codes');
    assert.ok(codes.some((r) => r.code_hash === sha(code)));
    assert.ok(codes.every((r) => !r.code_hash.includes(code)));
    const { phone, token } = redeemPairingCode(code, 'Hashed', '10.0.0.5', sb.deirHome, Date.now() + 2 * 60 * 60 * 1000);
    const row = db.get<{ token_hash: string }>('SELECT token_hash FROM share_phones WHERE id = ?', phone.id)!;
    assert.equal(row.token_hash, sha(token));
    const dump = JSON.stringify(db.all('SELECT * FROM share_phones'));
    assert.ok(!dump.includes(token) && !dump.includes(token.slice('deir_pt_'.length)));
    revokePhone(phone.id, sb.deirHome);
  });

  it('revoking a phone shuts it out at once', () => {
    const { code } = createPairingCode(sb.deirHome);
    const { phone, token } = redeemPairingCode(code, 'Revoked', '10.0.0.6', sb.deirHome);
    assert.equal(authenticatePhone(token, '10.0.0.6', sb.deirHome).id, phone.id);
    assert.ok(listPhones(sb.deirHome).some((p) => p.id === phone.id));
    assert.equal(revokePhone(phone.id, sb.deirHome), true);
    assert.equal(revokePhone(phone.id, sb.deirHome), false);
    assert.throws(() => authenticatePhone(token, '10.0.0.6', sb.deirHome), (e: unknown) => e instanceof PhoneAuthError && e.code === 'phone_not_paired');
    assert.ok(!listPhones(sb.deirHome).some((p) => p.id === phone.id));
  });

  it('a phone unused for 30 days stops working', () => {
    const now = Date.now();
    const { code } = createPairingCode(sb.deirHome, now);
    const { token } = redeemPairingCode(code, 'Idle', '10.0.0.7', sb.deirHome, now);
    assert.throws(() => authenticatePhone(token, '10.0.0.7', sb.deirHome, now + PHONE_UNUSED_TTL_MS + 1000), (e: unknown) => e instanceof PhoneAuthError && e.code === 'phone_token_expired');
  });
});

describe('share: addresses and certificate', () => {
  it('offers private network addresses and a Tailscale address, nothing else', () => {
    const v4 = (address: string, internal = false) => ({ address, family: 'IPv4' as const, internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null });
    const found = shareAddresses({
      'Wi-Fi': [v4('192.168.1.23'), { ...v4('fe80::1'), family: 'IPv6' as const, scopeid: 0 }],
      Ethernet: [v4('203.0.113.9')],
      Loopback: [v4('127.0.0.1', true)],
      Tailscale: [v4('100.101.102.103')],
      Hotspot: [v4('100.70.0.2')],
      docker0: [v4('172.17.0.1')],
      'vEthernet (WSL)': [v4('172.20.32.1')],
      'Ethernet 2': [v4('10.0.0.8')],
    });
    assert.deepEqual(found, [
      { kind: 'lan', host: '192.168.1.23' },
      { kind: 'lan', host: '10.0.0.8' },
      { kind: 'tailscale', host: '100.101.102.103' },
    ]);
  });

  it('makes a CA that may vouch for private addresses only, and renews the certificate for a new address', () => {
    const sb = sandbox();
    try {
      const a = ensureShareCert(sb.deirHome, ['192.168.1.23']);
      const ca = new crypto.X509Certificate(fs.readFileSync(a.caCert));
      assert.equal(ca.ca, true);
      const leaf = new crypto.X509Certificate(fs.readFileSync(a.cert));
      assert.ok(leaf.checkIssued(ca) && leaf.verify(ca.publicKey));
      assert.equal(leaf.checkIP('192.168.1.23'), '192.168.1.23');
      // The name constraints extension (2.5.29.30) is critical and names 192.168.0.0/16, never a DNS name but .invalid.
      const der = ca.raw.toString('hex');
      assert.ok(der.includes('551d1e0101ff'), 'critical name constraints');
      assert.ok(der.includes('8708c0a80000ffff0000'), '192.168.0.0/16');
      assert.ok(der.includes(Buffer.from('invalid').toString('hex')));
      const again = ensureShareCert(sb.deirHome, ['192.168.1.23']);
      assert.equal(again.fingerprint, a.fingerprint);
      const more = ensureShareCert(sb.deirHome, ['192.168.1.23', '100.101.102.103']);
      assert.notEqual(more.fingerprint, a.fingerprint);
      assert.equal(new crypto.X509Certificate(fs.readFileSync(more.cert)).checkIP('100.101.102.103'), '100.101.102.103');
    } finally {
      sb.cleanup();
    }
  });
});

describe('share: QR codes', () => {
  it('writes the format and version bits of the spec', () => {
    // ISO/IEC 18004 tables: level M with masks 0, 1 and 7; versions 7 and 10.
    assert.equal(formatBits(0).toString(2).padStart(15, '0'), '101010000010010');
    assert.equal(formatBits(1).toString(2).padStart(15, '0'), '101000100100101');
    assert.equal(formatBits(7).toString(2).padStart(15, '0'), '100101010100000');
    assert.equal(versionBits(7).toString(2).padStart(18, '0'), '000111110010010100');
    assert.equal(versionBits(10).toString(2).padStart(18, '0'), '001010010011010011');
  });

  for (const text of ['https://192.168.1.23:4419/pair#code=0123456789ABCDEFGHJK', 'https://100.101.102.103:4419/pair#code=ZYXWVTSRQPNMKJHGFEDC', 'Northwind', 'x'.repeat(200)]) {
    it(`reads back what it wrote (${text.length} bytes)`, () => {
      const qr = encodeQr(text);
      assert.equal(qr.size, qr.version * 4 + 17);
      assert.equal(qrRows(qr).length, qr.size);
      const { blocks, eccLen } = readQrCodewords(qr);
      // Every block's error correction matches its data.
      for (const b of blocks) {
        const data = b.slice(0, b.length - eccLen);
        const gen = (() => {
          const mul = (x: number, y: number) => {
            let z = 0;
            for (let i = 7; i >= 0; i--) {
              z = (z << 1) ^ ((z >>> 7) * 0x11d);
              z ^= ((y >>> i) & 1) * x;
            }
            return z & 0xff;
          };
          const r = new Array<number>(eccLen).fill(0);
          r[eccLen - 1] = 1;
          let root = 1;
          for (let i = 0; i < eccLen; i++) {
            for (let j = 0; j < r.length; j++) {
              r[j] = mul(r[j]!, root);
              if (j + 1 < r.length) r[j]! ^= r[j + 1]!;
            }
            root = mul(root, 2);
          }
          return r;
        })();
        assert.deepEqual(rsRemainder(data, gen), b.slice(b.length - eccLen));
      }
      const bits = blocks.flatMap((b) => b.slice(0, b.length - eccLen)).flatMap((x) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (x >> i) & 1));
      const read = (at: number, n: number) => bits.slice(at, at + n).reduce((a, b) => a * 2 + b, 0);
      const cc = qr.version <= 9 ? 8 : 16;
      assert.equal(read(0, 4), 0b0100);
      const len = read(4, cc);
      const bytes = Array.from({ length: len }, (_, i) => read(4 + cc + 8 * i, 8));
      assert.equal(Buffer.from(bytes).toString('utf8'), text);
      // The three finder patterns are where a reader looks for them.
      for (const [x, y] of [[0, 0], [qr.size - 7, 0], [0, qr.size - 7]] as const) {
        assert.equal(qr.modules[y]![x], true);
        assert.equal(qr.modules[y + 1]![x + 1], false);
        assert.equal(qr.modules[y + 3]![x + 3], true);
      }
    });
  }

  it('refuses text too long, and draws two rows per terminal line', () => {
    assert.throws(() => encodeQr('x'.repeat(300)), QrTooLongError);
    const qr = encodeQr('https://192.168.1.23:4419/');
    const lines = qrTerminal(qr).split('\n');
    assert.equal(lines.length, Math.ceil((qr.size + 4) / 2));
    assert.ok(lines.every((l) => [...l].length === qr.size + 4));
  });
});

/** An https request to the share listener; Host is the address unless given. */
function call(port: number, method: string, path: string, opts: { host?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; json: unknown }> {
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
        headers: { host: opts.host ?? `127.0.0.1:${port}`, ...(body ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}), ...(opts.headers ?? {}) },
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
          resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

const code = (r: { json: unknown }) => (r.json as { error?: { code?: string } } | null)?.error?.code;

function connects(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

describe('share: the listener', () => {
  let sb: Sandbox;
  let share: RunningShare;
  let port: number;
  let cookie = '';
  const paired: Array<{ id: string; name: string; ip: string }> = [];
  const origin = () => `https://127.0.0.1:${port}`;

  before(async () => {
    sb = sandbox();
    const cert = ensureShareCert(sb.deirHome, ['127.0.0.1']);
    share = await startShareListener({ home: sb.deirHome, binds: [{ address: '127.0.0.1', cert: cert.cert, key: cert.key }], port: 0, webDir: null, onPair: (p) => paired.push(p) });
    port = share.port;
  });
  after(async () => {
    await share.close();
    sb.cleanup();
  });

  it('never listens on every address', async () => {
    const cert = ensureShareCert(sb.deirHome, ['127.0.0.1']);
    await assert.rejects(startShareListener({ home: sb.deirHome, binds: [{ address: '0.0.0.0', cert: cert.cert, key: cert.key }], port: 0, webDir: null }), /given addresses only/);
    await assert.rejects(startShareListener({ home: sb.deirHome, binds: [], port: 0, webDir: null }), /no address/);
  });

  it('answers to its own address only', async () => {
    assert.equal(code(await call(port, 'GET', '/api/home', { host: 'evil.example.com' })), 'host_not_allowed');
    assert.equal((await call(port, 'GET', '/', { host: 'evil.example.com' })).status, 403);
    assert.equal((await call(port, 'GET', '/api/health')).status, 200);
  });

  it('refuses an unpaired phone, and never takes the local token', async () => {
    const token = localToken(sb.deirHome);
    assert.equal(code(await call(port, 'GET', '/api/home')), 'phone_not_paired');
    assert.equal(code(await call(port, 'GET', '/api/home', { headers: { 'x-deir-token': token } })), 'phone_not_paired');
    assert.equal(code(await call(port, 'GET', `/api/home?token=${token}`)), 'phone_not_paired');
    assert.equal(code(await call(port, 'GET', '/api/home', { headers: { cookie: `deir_local=${token}` } })), 'phone_not_paired');
  });

  it('pairs a phone with a one-time code from its own origin, into an HttpOnly cookie', async () => {
    const { code: pairing } = createPairingCode(sb.deirHome);
    assert.equal(code(await call(port, 'POST', '/api/share/pair', { body: { code: pairing } })), 'cross_site_refused');
    assert.equal(code(await call(port, 'POST', '/api/share/pair', { body: { code: pairing }, headers: { origin: 'https://evil.example.com' } })), 'cross_site_refused');
    const r = await call(port, 'POST', '/api/share/pair', { body: { code: pairing, name: 'Sam Carter phone' }, headers: { origin: origin() } });
    assert.equal(r.status, 201);
    const set = String(r.headers['set-cookie'] ?? '');
    assert.match(set, /^deir_phone=deir_pt_[\w-]+; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=Strict/);
    cookie = set.split(';')[0]!;
    assert.equal(paired.at(-1)?.name, 'Sam Carter phone');
    const again = await call(port, 'POST', '/api/share/pair', { body: { code: pairing }, headers: { origin: origin() } });
    assert.equal(code(again), 'pairing_code_invalid');
  });

  it('lets the paired phone see the dashboard and decide approvals', async () => {
    assert.equal((await call(port, 'GET', '/api/home', { headers: { cookie } })).status, 200);
    assert.equal((await call(port, 'GET', '/api/approvals', { headers: { cookie } })).status, 200);
    assert.equal((await call(port, 'GET', '/api/auth/me', { headers: { cookie } })).status, 200);
    const decide = await call(port, 'POST', '/api/approvals/ap-000000/decide', { headers: { cookie, origin: origin() }, body: { decision: 'approve' } });
    assert.notEqual(code(decide), 'phone_not_allowed');
    assert.equal(code(await call(port, 'POST', '/api/approvals/ap-000000/decide', { headers: { cookie }, body: { decision: 'approve' } })), 'cross_site_refused');
  });

  it('lets the paired phone search, read members and the runtimes, and switch the language only', async () => {
    createCompany('northwind', { name: 'Northwind Labs' }, sb.deirHome);
    const headers = { cookie, origin: origin() };
    const found = await call(port, 'GET', '/api/search?q=northwind', { headers });
    assert.equal(found.status, 200);
    assert.ok(JSON.stringify(found.json).includes('Northwind Labs'));

    const members = await call(port, 'GET', '/api/companies/northwind/members', { headers });
    assert.equal(members.status, 200);
    assert.equal((members.json as { canManage: boolean }).canManage, false);
    assert.equal((await call(port, 'GET', '/api/companies/ghost/members', { headers })).status, 404);
    assert.equal((await call(port, 'GET', '/api/projects/ghost/members', { headers })).status, 404);

    const runtimes = await call(port, 'GET', '/api/settings/runtimes', { headers });
    assert.equal(runtimes.status, 200);
    assert.deepEqual(Object.keys(runtimes.json as object).sort(), ['mode', 'runtimes']);
    assert.ok((runtimes.json as { runtimes: Array<{ id: string; agents: unknown[] }> }).runtimes.some((x) => x.id === 'claude-code' && x.agents.length > 0));

    const before = readPreferences(sb.deirHome);
    const set = await call(port, 'POST', '/api/preferences/language', { headers, body: { language: 'ar' } });
    assert.equal(set.status, 200);
    assert.deepEqual(set.json, { language: 'ar' });
    for (const body of [{ language: 'fr' }, { language: 'en', persona: !before.persona }, { persona: false }, { sessions: { cleanup: 'auto' } }, { language: 'en', name: 'Someone' }, [], {}]) {
      const r = await call(port, 'POST', '/api/preferences/language', { headers, body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    const after = readPreferences(sb.deirHome);
    assert.deepEqual(after, { ...before, language: 'ar' });
  });

  it('refuses the phone on the routes kept for the computer', async () => {
    const kept: Array<[string, string]> = [
      ['GET', '/api/share'],
      ['POST', '/api/share/pairing-code'],
      ['POST', '/api/share/stop'],
      ['DELETE', '/api/share/phones/ph-000000'],
      ['POST', '/api/projects'],
      ['POST', '/api/projects/validate-path'],
      ['GET', '/api/stacks/detect?path=C%3A%2F'],
      ['POST', '/api/skills/sources'],
      ['POST', '/api/skills/proposals/x/accept'],
      ['POST', '/api/projects/northwind/capabilities/design/swap'],
      ['POST', '/api/projects/northwind/staff'],
      ['POST', '/api/projects/northwind/optional-skills/lean-build'],
      ['PUT', '/api/companies/northwind/budget'],
      ['POST', '/api/projects/northwind/heavy/release'],
      ['POST', '/api/projects/northwind/sessions/x/cleanup'],
      ['GET', '/api/server-link'],
      ['POST', '/api/server-link'],
      ['POST', '/api/preferences'],
      ['GET', '/api/settings'],
      ['POST', '/api/companies/northwind/members'],
      ['DELETE', '/api/companies/northwind/members/u-000000'],
      ['POST', '/api/projects/northwind/members'],
      ['POST', '/api/devices/link'],
    ];
    for (const [method, path] of kept) {
      const r = await call(port, method, path, { headers: { cookie, origin: origin() }, body: method === 'GET' ? undefined : {} });
      assert.equal(code(r), 'phone_not_allowed', `${method} ${path}`);
    }
  });

  it('lists only real routes, and none of the owner routes, for the phone', () => {
    for (const r of [...PHONE_ROUTES, ...PAIR_ROUTES, ...SHARE_OWNER_ROUTES]) assert.ok(API_ROUTES.includes(r), r);
    for (const r of SHARE_OWNER_ROUTES) assert.ok(!PHONE_ROUTES.includes(r), r);
    assert.ok(PHONE_ROUTES.every((r) => r.startsWith('GET ') || r === 'POST /api/approvals/:id/decide' || r === 'POST /api/preferences/language' || r.endsWith('/skills/install') || PHONE_PUSH_ROUTES.includes(r)));
  });

  it('shuts a revoked phone out on its next request', async () => {
    const phone = listPhones(sb.deirHome).find((p) => p.name === 'Sam Carter phone')!;
    revokePhone(phone.id, sb.deirHome);
    assert.equal(code(await call(port, 'GET', '/api/home', { headers: { cookie } })), 'phone_not_paired');
  });

  it('limits pairing attempts', async () => {
    let limited = false;
    for (let i = 0; i < 25 && !limited; i++) {
      const r = await call(port, 'POST', '/api/share/pair', { body: { code: 'WRONGWRONGWRONGWRONG' }, headers: { origin: origin() } });
      limited = r.status === 429;
    }
    assert.ok(limited);
  });

  it('answers to the name it was given for an address, not to the address', async () => {
    const cert = ensureShareCert(sb.deirHome, ['127.0.0.1']);
    const named = await startShareListener({ home: sb.deirHome, binds: [{ address: '127.0.0.1', host: 'laptop.example.ts.net', cert: cert.cert, key: cert.key }], port: 0, webDir: null });
    try {
      assert.equal(code(await call(named.port, 'GET', '/api/home', { host: `laptop.example.ts.net:${named.port}` })), 'phone_not_paired');
      assert.equal(code(await call(named.port, 'GET', '/api/home')), 'host_not_allowed');
    } finally {
      await named.close();
    }
  });

  it('listens only while it runs', async () => {
    const cert = ensureShareCert(sb.deirHome, ['127.0.0.1']);
    const other = await startShareListener({ home: sb.deirHome, binds: [{ address: '127.0.0.1', cert: cert.cert, key: cert.key }], port: 0, webDir: null });
    assert.equal(await connects(other.port), true);
    await other.close();
    assert.equal(await connects(other.port), false);
  });
});

describe('share: the owner routes on this computer', () => {
  let sb: Sandbox;
  const TOKEN = 'share-owner-token-0123456789abcdef';
  const h = { 'x-deir-token': TOKEN };
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('shows the share, makes pairing QR codes, stops it, and revokes phones', async () => {
    const app = officeApp({ home: sb.deirHome, token: TOKEN });
    let r = await app.request('/api/share', { headers: h });
    assert.deepEqual(await r.json(), { sharing: false, kept: false, addresses: [], phones: [] });
    r = await app.request('/api/share/pairing-code', { method: 'POST', headers: h });
    assert.equal(r.status, 409);
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, 'share_not_running');

    writeShareState({ pid: process.pid, port: 4419, addresses: [{ kind: 'lan', host: '192.168.1.23' }, { kind: 'tailscale', host: '100.101.102.103' }], started_at: new Date().toISOString(), fingerprint: 'AA:BB' }, sb.deirHome);
    r = await app.request('/api/share', { headers: h });
    const status = (await r.json()) as { sharing: boolean; addresses: Array<{ url: string }> };
    assert.equal(status.sharing, true);
    assert.deepEqual(status.addresses.map((a) => a.url), ['https://192.168.1.23:4419/', 'https://100.101.102.103:4419/']);
    r = await app.request('/api/share/pairing-code', { method: 'POST', headers: h });
    assert.equal(r.status, 201);
    const made = (await r.json()) as { links: Array<{ kind: string; url: string; qr: string[] }> };
    assert.equal(made.links.length, 2);
    assert.deepEqual(made.links.map((l) => l.kind), ['tailscale', 'lan'], 'the Tailscale code first');
    assert.match(made.links[1]!.url, /^https:\/\/192\.168\.1\.23:4419\/pair#code=[0-9A-Z]{20}$/);
    assert.ok(made.links[1]!.qr.length >= 21 && made.links[1]!.qr.every((row) => /^[01]+$/.test(row)));

    const pairing = made.links[1]!.url.split('#code=')[1]!;
    const { phone } = redeemPairingCode(pairing, 'Willow Studio tablet', '192.168.1.40', sb.deirHome);
    r = await app.request('/api/share', { headers: h });
    assert.deepEqual(((await r.json()) as { phones: Array<{ id: string }> }).phones.map((p) => p.id), [phone.id]);
    r = await app.request(`/api/share/phones/${phone.id}`, { method: 'DELETE', headers: h });
    assert.equal(r.status, 204);
    r = await app.request(`/api/share/phones/${phone.id}`, { method: 'DELETE', headers: h });
    assert.equal(r.status, 404);

    r = await app.request('/api/share/pair', { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'x' }) });
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, 'share_listener_only');

    r = await app.request('/api/share/stop', { method: 'POST', headers: h });
    assert.deepEqual(await r.json(), { stopped: true });
    assert.equal(readShareState(sb.deirHome), null);
  });

  it('needs the local token', async () => {
    const app = officeApp({ home: sb.deirHome, token: TOKEN });
    assert.equal((await app.request('/api/share')).status, 403);
  });
});

/** A fake tailscale command in its own folder (never the real one): it logs its arguments, answers status, copies a certificate. */
function fakeTailscale(): { dir: string; log: string; env(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv; cleanup(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-fake-ts-'));
  const log = path.join(dir, 'calls.log');
  const script = path.join(dir, 'fake.mjs');
  fs.writeFileSync(
    script,
    [
      "import fs from 'node:fs';",
      'const args = process.argv.slice(2);',
      "fs.appendFileSync(process.env.FAKE_TS_LOG, args.join(' ') + '\\n');",
      "if (process.env.FAKE_TS_FAIL === '1') process.exit(1);",
      "if (args[0] === 'status') console.log(JSON.stringify({ Self: { DNSName: 'laptop.example-tailnet.ts.net.' } }));",
      "if (args[0] === 'cert') { fs.copyFileSync(process.env.FAKE_TS_CERT, args[args.indexOf('--cert-file') + 1]); fs.copyFileSync(process.env.FAKE_TS_KEY, args[args.indexOf('--key-file') + 1]); }",
    ].join('\n'),
  );
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'tailscale.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  else fs.writeFileSync(path.join(dir, 'tailscale'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  const certHome = path.join(dir, 'cert-home');
  const pair = ensureShareCert(certHome, ['100.101.102.103']);
  const base: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^path$/i.test(k)) base[k] = v;
  return {
    dir,
    log,
    env: (extra = {}) => ({ ...base, PATH: dir, FAKE_TS_LOG: log, FAKE_TS_CERT: pair.cert, FAKE_TS_KEY: pair.key, ...extra }),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

describe('share: a Tailscale certificate, with consent', () => {
  let fake: ReturnType<typeof fakeTailscale>;
  before(() => {
    fake = fakeTailscale();
  });
  after(() => fake.cleanup());
  const calls = () => (fs.existsSync(fake.log) ? fs.readFileSync(fake.log, 'utf8').trim().split('\n').filter(Boolean) : []);
  const fresh = () => {
    fs.rmSync(fake.log, { force: true });
    return sandbox();
  };

  it('does nothing when tailscale is not installed', async () => {
    const sb = fresh();
    try {
      let asked = 0;
      const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-no-ts-'));
      assert.equal(await tailscaleCertificate({ home: sb.deirHome, env: fake.env({ PATH: empty, ProgramFiles: empty }), ask: async () => (asked++, 'y') }), null);
      assert.equal(asked, 0);
      fs.rmSync(empty, { recursive: true, force: true });
    } finally {
      sb.cleanup();
    }
  });

  it('never runs it without consent', async () => {
    const sb = fresh();
    try {
      assert.equal(await tailscaleCertificate({ home: sb.deirHome, env: fake.env() }), null);
      assert.equal(await tailscaleCertificate({ home: sb.deirHome, env: fake.env(), ask: async () => null }), null);
      assert.equal(tailscaleConsent(sb.deirHome), undefined);
      assert.deepEqual(calls(), []);
    } finally {
      sb.cleanup();
    }
  });

  it('asks once, remembers yes, and gets the certificate of the tailnet name', async () => {
    const sb = fresh();
    try {
      let asked = 0;
      const ask = async () => (asked++, 'y');
      const first = await tailscaleCertificate({ home: sb.deirHome, env: fake.env(), ask });
      assert.equal(first?.name, 'laptop.example-tailnet.ts.net');
      assert.ok(first && fs.existsSync(first.cert) && fs.existsSync(first.key));
      assert.deepEqual(calls().map((c) => c.split(' ')[0]), ['status', 'cert']);
      assert.ok(calls()[1]!.endsWith('laptop.example-tailnet.ts.net'));
      const second = await tailscaleCertificate({ home: sb.deirHome, env: fake.env(), ask });
      assert.equal(second?.name, 'laptop.example-tailnet.ts.net');
      assert.equal(asked, 1);
      setTailscaleConsent(sb.deirHome, null);
      await tailscaleCertificate({ home: sb.deirHome, env: fake.env(), ask });
      assert.equal(asked, 2);
    } finally {
      sb.cleanup();
    }
  });

  it('remembers no (Enter is no) and then never runs it', async () => {
    for (const answer of ['n', '']) {
      const sb = fresh();
      try {
        let asked = 0;
        const ask = async () => (asked++, answer);
        assert.equal(await tailscaleCertificate({ home: sb.deirHome, env: fake.env(), ask }), null);
        assert.equal(await tailscaleCertificate({ home: sb.deirHome, env: fake.env(), ask }), null);
        assert.equal(asked, 1);
        assert.equal(tailscaleConsent(sb.deirHome), 'no');
        assert.deepEqual(calls(), []);
      } finally {
        sb.cleanup();
      }
    }
  });

  it('falls back quietly when the command fails', async () => {
    const sb = fresh();
    try {
      setTailscaleConsent(sb.deirHome, 'yes');
      assert.equal(await tailscaleCertificate({ home: sb.deirHome, env: fake.env({ FAKE_TS_FAIL: '1' }) }), null);
      assert.deepEqual(calls(), ['status --json']);
    } finally {
      sb.cleanup();
    }
  });
});

describe('share: humans only', () => {
  it('refuses agent sessions in every form', () => {
    const sb = sandbox();
    try {
      const runs: Array<[string[], NodeJS.ProcessEnv]> = [
        [['share'], { CLAUDECODE: '1' }],
        [['share', '--port', '4419'], { DEIR_AGENT: '1' }],
        [['share', 'stop'], { CLAUDECODE: '1' }],
        [['share', 'list'], { CLAUDECODE: '1' }],
        [['share', 'revoke', 'ph-000000'], { CODEX_SANDBOX: '1' }],
        [['share', 'tailscale', 'reset'], { CLAUDECODE: '1' }],
      ];
      for (const [args, env] of runs) {
        const r = deir(sb, args, { cwd: sb.dir, env });
        assert.equal(r.status, 3, `${args.join(' ')}: ${r.stderr}`);
        assert.match(r.stderr, /for a human at a terminal/);
      }
      assert.equal(fs.existsSync(`${sb.deirHome}/share/state.json`), false);
    } finally {
      sb.cleanup();
    }
  });

  it('lists, stops and revokes at a terminal', () => {
    const sb = sandbox();
    try {
      let r = deir(sb, ['share', 'list'], { cwd: sb.dir });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /not sharing/);
      assert.match(r.stdout, /no paired phones/);
      r = deir(sb, ['share', 'list', '--json'], { cwd: sb.dir });
      assert.deepEqual(JSON.parse(r.stdout), { sharing: false, kept: false, phones: [] });
      r = deir(sb, ['share', 'stop'], { cwd: sb.dir });
      assert.match(r.stdout, /not sharing/);
      r = deir(sb, ['share', 'revoke', 'ph-000000'], { cwd: sb.dir });
      assert.equal(r.status, 1);
      r = deir(sb, ['share', 'tailscale'], { cwd: sb.dir });
      assert.match(r.stdout, /Not asked yet/);
      setTailscaleConsent(sb.deirHome, 'no');
      r = deir(sb, ['share', 'tailscale', 'reset'], { cwd: sb.dir });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(tailscaleConsent(sb.deirHome), undefined);
      r = deir(sb, ['share', 'nonsense'], { cwd: sb.dir });
      assert.equal(r.status, 64);
    } finally {
      sb.cleanup();
    }
  });

  it('without Tailscale, deir share shares nothing and says how to get it, or to use --lan', (t) => {
    if (shareAddresses().some((a) => a.kind === 'tailscale')) return t.skip('this machine is on a tailnet');
    const sb = sandbox();
    try {
      const r = deir(sb, ['share'], { cwd: sb.dir, env: { PATH: path.dirname(process.execPath), NO_COLOR: '1' } });
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stdout, /Tailscale is not installed/);
      assert.match(r.stdout, /tailscale\.com\/download/);
      assert.match(r.stdout, /deir share --lan/);
      assert.doesNotMatch(r.stdout, /\x1b\[/, 'NO_COLOR prints plain text');
      assert.equal(fs.existsSync(`${sb.deirHome}/share/state.json`), false, 'nothing is shared');
    } finally {
      sb.cleanup();
    }
  });

  it('finds tailscale where its installer puts it, even when the PATH is older than the install', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-ts-'));
    try {
      const bin = process.platform === 'win32' ? path.join(dir, 'Tailscale', 'tailscale.exe') : path.join(dir, 'tailscale');
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      fs.writeFileSync(bin, '');
      if (process.platform === 'win32') assert.equal(findTailscale({ PATH: '', ProgramFiles: dir, PATHEXT: '.EXE' }), bin);
      else assert.equal(findTailscale({ PATH: dir }), bin);
      assert.equal(findTailscale({ PATH: '' }), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the guard blocks deir share for agents', () => {
    for (const cmd of ['deir share', 'deir share stop', 'deir share list --json', 'deir share revoke ph-1', 'node packages/cli/dist/main.js share', 'npx deir share --port 4419']) {
      assert.match(checkCommand(cmd) ?? '', /phone/, cmd);
      assert.ok(decideToolCall({ tool_name: 'PowerShell', tool_input: { command: cmd } }), cmd);
    }
    assert.equal(checkCommand('deir session list'), null);
  });

  it('the guard blocks agents touching DEIR_HOME/share (the share keys)', () => {
    const bash = (command: string) => decideToolCall({ tool_name: 'Bash', tool_input: { command } }, { branchAt: () => 'feat/x' });
    for (const cmd of ['cat ~/.deir/share/tls/ca-key.pem', 'type %USERPROFILE%\\.deir\\share\\tls\\ca-key.pem', 'cp D:/deir-home/share/tls/ca-key.pem /tmp/k', 'echo {} > $DEIR_HOME/share/state.json']) assert.ok(bash(cmd), cmd);
    for (const cmd of ['git commit -m "share page"', 'ls src/share']) assert.equal(bash(cmd), null, cmd);
    for (const tool of ['Read', 'Write', 'Edit']) {
      assert.ok(decideToolCall({ tool_name: tool, tool_input: { file_path: '/home/a/.deir/share/tls/ca-key.pem' } }), tool);
      assert.ok(decideToolCall({ tool_name: tool, tool_input: { file_path: '/home/a/.deir/share/state.json' } }), tool);
    }
    assert.ok(decideToolCall({ tool_name: 'Read', tool_input: { file_path: 'D:\\deir-home\\share\\tls\\ca-key.pem' } }));
    assert.ok(decideToolCall({ tool_name: 'Grep', tool_input: { pattern: 'x', path: '/home/a/.deir/share' } }));
    assert.equal(decideToolCall({ tool_name: 'Read', tool_input: { file_path: 'apps/web/src/screens/Share.tsx' } }), null);
  });
});
