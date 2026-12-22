// Web Push with Node's crypto only: the VAPID key pair, the signed VAPID header (RFC 8292) and the
// aes128gcm payload encryption (RFC 8291). The private key never leaves this module's callers on the
// server: it is not returned by any route and not logged.
import crypto from 'node:crypto';

/** A VAPID key pair: the public key as the browser needs it, the private key as a JWK. */
export interface VapidKeys {
  /** Uncompressed P-256 point, base64url (65 bytes). */
  publicKey: string;
  privateJwk: crypto.JsonWebKey;
}

/** A browser's push subscription: where to send, and the keys to encrypt for. */
export interface PushTarget {
  endpoint: string;
  /** The browser's P-256 public key, base64url. */
  p256dh: string;
  /** The browser's auth secret, base64url (16 bytes). */
  auth: string;
}

const b64u = (b: Buffer | Uint8Array): string => Buffer.from(b).toString('base64url');
const fromB64u = (s: string): Buffer => Buffer.from(s, 'base64url');

/** A new VAPID key pair. */
export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), fromB64u(pub.x!), fromB64u(pub.y!)]);
  return { publicKey: b64u(raw), privateJwk: privateKey.export({ format: 'jwk' }) };
}

/** The Authorization header value for one push service: "vapid t=<jwt>, k=<public key>". */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = crypto.createPrivateKey({ key: keys.privateJwk, format: 'jwk' });
  const signature = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${keys.publicKey}`;
}

/** Record size written in the header; one record holds the whole payload. */
const RECORD_SIZE = 4096;

/**
 * Encrypts a payload for one subscription (RFC 8291, aes128gcm, a single record). `ephemeral` and `salt`
 * are for tests only.
 */
export function encryptPayload(target: Pick<PushTarget, 'p256dh' | 'auth'>, payload: Buffer, ephemeral?: crypto.ECDH, salt = crypto.randomBytes(16)): Buffer {
  const uaPublic = fromB64u(target.p256dh);
  const authSecret = fromB64u(target.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('p256dh must be an uncompressed P-256 point');
  if (authSecret.length !== 16) throw new Error('auth must be 16 bytes');
  if (payload.length > RECORD_SIZE - 17 - 86) throw new Error('payload too large for one record');
  const ecdh = ephemeral ?? crypto.createECDH('prime256v1');
  if (!ephemeral) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 ends the last (and only) record; no padding.
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** How a push went: sent, gone (the subscription is dead and should be removed), or failed. */
export type PushResult = 'sent' | 'gone' | 'failed';

export type PushFetch = (url: string, init: { method: string; headers: Record<string, string>; body: Buffer }) => Promise<{ status: number }>;

/** Sends one notification. Never throws: a network error is "failed". */
export async function sendPush(target: PushTarget, payload: unknown, keys: VapidKeys, subject: string, send: PushFetch, ttlSeconds = 24 * 3600): Promise<PushResult> {
  try {
    const body = encryptPayload(target, Buffer.from(JSON.stringify(payload)));
    const res = await send(target.endpoint, {
      method: 'POST',
      headers: {
        authorization: vapidAuthorization(target.endpoint, keys, subject),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(ttlSeconds),
        urgency: 'high',
      },
      body,
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    return res.status >= 200 && res.status < 300 ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}

/** The default sender: the global fetch, with a timeout. */
export const fetchPush: PushFetch = async (url, init) => {
  const res = await fetch(url, { method: init.method, headers: init.headers, body: new Uint8Array(init.body), redirect: 'error', signal: AbortSignal.timeout(10_000) });
  await res.arrayBuffer().catch(() => undefined);
  return { status: res.status };
};
