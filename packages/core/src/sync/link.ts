// The laptop's link to a Deir server: link with a one-time code, unlink, status, and the
// 30-day token rotation. The device token is kept in deir.db (settings, key "sync:link") encrypted with
// AES-256-GCM; the key is a random file in DEIR_HOME readable only by the user (link.key). The token is never
// printed, logged or returned by the local API. Only HTTPS servers are accepted, except localhost and
// 127.0.0.1, and plain HTTP anywhere when DEIR_SYNC_ALLOW_HTTP=1 (the Docker test network only).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeDb } from '../db/database.js';
import { readSetting, writeSetting } from '../db/settings.js';
import { deirHome } from '../paths.js';
import { asRecord, asString } from '../util/coerce.js';

const SETTING = 'sync:link';
const KEY_FILE = 'link.key';
const TIMEOUT_MS = 15_000;

/** Where the link stands. "revoked" and "expired": the server stopped the token (Settings says so). */
export type LinkState = 'linked' | 'revoked' | 'expired';

/** The link as Settings and "deir link status" show it: never the token. */
export interface LinkStatus {
  linked: boolean;
  state: LinkState | 'unlinked';
  server_url?: string;
  server_id?: string;
  device_id?: string;
  device_name?: string;
  user?: { id: string; name: string };
  linked_at?: string;
  rotated_at?: string;
  rotate_after?: string;
  last_error?: string;
}

interface StoredLink {
  server_url: string;
  server_id: string;
  device_id: string;
  device_name: string;
  user: { id: string; name: string };
  token_enc: string;
  linked_at: string;
  rotated_at?: string;
  rotate_after: string;
  state: LinkState;
  last_error?: string;
}

/** A refusal the person can act on; `code` is stable for the API and the tests. */
export class LinkError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = 'LinkError';
  }
}

export type Fetch = typeof fetch;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The server's address in its one stored form (scheme://host[:port][/path], no trailing slash), or LinkError.
 * HTTPS only, except localhost and 127.0.0.1; DEIR_SYNC_ALLOW_HTTP=1 allows plain HTTP (tests only).
 */
export function checkServerUrl(raw: string, env: NodeJS.ProcessEnv = process.env): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new LinkError('server_url_invalid', 'the server address must be a full URL, e.g. https://deir.example.com');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new LinkError('server_url_invalid', 'the server address must start with https://');
  if (url.username || url.password || url.search || url.hash) throw new LinkError('server_url_invalid', 'the server address must not carry a user name, password, query or #fragment');
  if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname) && env.DEIR_SYNC_ALLOW_HTTP !== '1') {
    throw new LinkError('server_url_insecure', 'plain http:// is refused (the token would travel in clear); use https://, or http://localhost for a server on this machine');
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

// ---------------------------------------------------------------------------------------------------
// The token at rest

/** The key file: made once, 32 random bytes, mode 0600 (on Windows DEIR_HOME sits in the user's profile). */
function key(home: string): Buffer {
  const file = path.join(home, KEY_FILE);
  try {
    const k = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    if (k.length === 32) return k;
  } catch {
    // no key yet
  }
  fs.mkdirSync(home, { recursive: true });
  const k = crypto.randomBytes(32);
  fs.writeFileSync(file, k.toString('base64') + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // some file systems ignore modes
  }
  return k;
}

/** AES-256-GCM, bound to the device id (as associated data): v1.<iv>.<tag>.<ciphertext>, base64url. */
export function encryptToken(home: string, token: string, deviceId: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(home), iv);
  c.setAAD(Buffer.from(`deir-sync-link:${deviceId}`));
  const ct = Buffer.concat([c.update(token, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function decryptToken(home: string, sealed: string, deviceId: string): string {
  const [v, iv, tag, ct] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new LinkError('link_token_unreadable', 'the stored device token is unreadable; unlink and link again');
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key(home), Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(`deir-sync-link:${deviceId}`));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch {
    throw new LinkError('link_token_unreadable', 'the stored device token cannot be decrypted (was link.key changed?); unlink and link again');
  }
}

function readStored(home: string): StoredLink | undefined {
  const r = asRecord(readSetting(home, SETTING));
  if (!asString(r.server_url) || !asString(r.device_id)) return undefined;
  return r as unknown as StoredLink;
}

function writeStored(home: string, link: StoredLink | null): void {
  if (link) writeSetting(home, SETTING, link);
  else homeDb(home).run('DELETE FROM settings WHERE key = ?', SETTING);
}

/** The link as it can be shown: never the token. */
export function linkStatus(home: string = deirHome()): LinkStatus {
  const s = readStored(home);
  if (!s) return { linked: false, state: 'unlinked' };
  return {
    linked: s.state === 'linked',
    state: s.state,
    server_url: s.server_url,
    server_id: s.server_id,
    device_id: s.device_id,
    device_name: s.device_name,
    user: s.user,
    linked_at: s.linked_at,
    ...(s.rotated_at ? { rotated_at: s.rotated_at } : {}),
    rotate_after: s.rotate_after,
    ...(s.last_error ? { last_error: s.last_error } : {}),
  };
}

/** The device token of a live link (for the sync runner); undefined when not linked. */
export function linkToken(home: string = deirHome()): string | undefined {
  const s = readStored(home);
  if (!s || s.state !== 'linked' || !s.token_enc) return undefined;
  return decryptToken(home, s.token_enc, s.device_id);
}

// ---------------------------------------------------------------------------------------------------
// Talking to the server

const packageJson = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');

/** The version of this Deir, as the Devices page shows it. */
export function deirVersion(): string {
  try {
    return asString(asRecord(JSON.parse(fs.readFileSync(packageJson, 'utf8'))).version, 'unknown');
  } catch {
    return 'unknown';
  }
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

async function call(fetchFn: Fetch, url: string, init: { method: string; token?: string; body?: unknown }): Promise<Answer> {
  // A certificate that cannot be verified is never accepted: refuse when verification was switched off.
  if (url.startsWith('https:') && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new LinkError('tls_verification_off', 'NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks; unset it to talk to a server');
  }
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: init.method,
      headers: { 'content-type': 'application/json', accept: 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      // A redirect could move the token to another host or to plain http: never follow one.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof LinkError) throw e;
    throw new LinkError('server_unreachable', `cannot reach the server (${e instanceof Error ? e.message : String(e)})`, 502);
  }
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = asRecord(text ? JSON.parse(text) : {});
  } catch {
    body = {};
  }
  return { status: res.status, body };
}

function errorOf(a: Answer): { code: string; message: string } {
  const e = asRecord(a.body.error);
  return { code: asString(e.code, `http_${a.status}`), message: asString(e.message, `the server answered ${a.status}`) };
}

/** Links this laptop: trades the one-time code for a device token and stores it encrypted. */
export async function linkLaptop(
  input: { serverUrl: string; code: string; deviceName?: string; home?: string; env?: NodeJS.ProcessEnv; fetch?: Fetch; now?: number },
): Promise<LinkStatus> {
  const home = input.home ?? deirHome();
  const base = checkServerUrl(input.serverUrl, input.env);
  const existing = readStored(home);
  if (existing?.state === 'linked') throw new LinkError('already_linked', `already linked to ${existing.server_url}; unlink first`, 409);
  const code = input.code.trim();
  if (!code) throw new LinkError('link_code_missing', 'type the link code from the server (Settings, Devices, Link a laptop)');
  const deviceName = (input.deviceName ?? os.hostname()).trim().slice(0, 80) || 'laptop';
  const a = await call(input.fetch ?? fetch, `${base}/api/devices/link`, {
    method: 'POST',
    body: { code, device_name: deviceName, platform: process.platform, deir_version: deirVersion() },
  });
  if (a.status !== 201) {
    const e = errorOf(a);
    throw new LinkError(e.code, e.message, a.status === 429 ? 429 : 400);
  }
  const token = asString(a.body.token);
  const deviceId = asString(a.body.device_id);
  const user = asRecord(a.body.user);
  if (!token.startsWith('deir_dt_') || !deviceId) throw new LinkError('server_answer_invalid', 'the server answered without a device token; is it a Deir server?', 502);
  const now = new Date(input.now ?? Date.now()).toISOString();
  writeStored(home, {
    server_url: base,
    server_id: asString(a.body.server_id),
    device_id: deviceId,
    device_name: deviceName,
    user: { id: asString(user.id), name: asString(user.name) },
    token_enc: encryptToken(home, token, deviceId),
    linked_at: now,
    rotate_after: asString(a.body.rotate_after, now),
    state: 'linked',
  });
  return linkStatus(home);
}

/**
 * Unlinks: tells the server (best effort), then forgets the token here. Works offline too: then the server's
 * row stays until it is revoked there. `told_server` says whether the server confirmed.
 */
export async function unlinkLaptop(input: { home?: string; fetch?: Fetch } = {}): Promise<{ was_linked: boolean; told_server: boolean; server_url?: string }> {
  const home = input.home ?? deirHome();
  const s = readStored(home);
  if (!s) return { was_linked: false, told_server: false };
  let told = false;
  if (s.state === 'linked' && s.token_enc) {
    try {
      const token = decryptToken(home, s.token_enc, s.device_id);
      const a = await call(input.fetch ?? fetch, `${s.server_url}/api/devices/unlink`, { method: 'POST', token, body: {} });
      told = a.status === 204;
    } catch {
      told = false;
    }
  }
  writeStored(home, null);
  return { was_linked: true, told_server: told, server_url: s.server_url };
}

/** A refusal of the token by the server: the link is marked stopped and the token is forgotten. */
function stopped(home: string, s: StoredLink, code: string, message: string): void {
  writeStored(home, { ...s, token_enc: '', state: code === 'device_token_expired' ? 'expired' : 'revoked', last_error: message });
}

const TOKEN_REFUSALS = new Set(['device_revoked', 'device_token_expired', 'device_token_invalid']);

/** True for a server answer that means the device token stopped working (revoked, expired or unknown). */
export function isTokenRefusal(code: string): boolean {
  return TOKEN_REFUSALS.has(code);
}

/** The sync runner got a token refusal: the link shows "Unlinked by the server" and the token is forgotten. */
export function markLinkStopped(home: string, code: string, message: string): void {
  const s = readStored(home);
  if (s && s.state === 'linked') stopped(home, s, code, message);
}

/**
 * The service's rotation check: when the token is due (30 days after it was issued), asks the server for a
 * new one and stores it. A server that refuses the token stops the link ("Unlinked by the server"). Network
 * trouble changes nothing; the next check tries again.
 */
export async function rotateIfDue(input: { home?: string; fetch?: Fetch; now?: number; force?: boolean } = {}): Promise<'not_linked' | 'not_due' | 'rotated' | 'stopped' | 'failed'> {
  const home = input.home ?? deirHome();
  const s = readStored(home);
  if (!s || s.state !== 'linked' || !s.token_enc) return 'not_linked';
  const now = input.now ?? Date.now();
  if (!input.force && Date.parse(s.rotate_after) > now) return 'not_due';
  let a: Answer;
  try {
    a = await call(input.fetch ?? fetch, `${s.server_url}/api/devices/rotate`, { method: 'POST', token: decryptToken(home, s.token_enc, s.device_id), body: {} });
  } catch (e) {
    writeStored(home, { ...s, last_error: e instanceof Error ? e.message : String(e) });
    return 'failed';
  }
  if (a.status === 401 && TOKEN_REFUSALS.has(errorOf(a).code)) {
    stopped(home, s, errorOf(a).code, errorOf(a).message);
    return 'stopped';
  }
  const token = asString(a.body.token);
  if (a.status !== 200 || !token.startsWith('deir_dt_')) {
    writeStored(home, { ...s, last_error: errorOf(a).message });
    return 'failed';
  }
  const { last_error: _gone, ...rest } = s;
  writeStored(home, { ...rest, token_enc: encryptToken(home, token, s.device_id), rotated_at: new Date(now).toISOString(), rotate_after: asString(a.body.rotate_after) });
  return 'rotated';
}
