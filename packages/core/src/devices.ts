// Server mode: linking laptops. A signed-in person makes a one-time link code (10 minutes,
// single use, at most 5 open); the laptop trades it for a device token. Codes and tokens are stored as sha256
// only and compared in constant time. A device token reaches the sync routes only (the shell enforces that);
// the laptop rotates it every 30 days, the old one keeps working for 10 minutes or until the new one is used,
// and a token unused for 90 days stops working. Revoking a device stops its token at once.
import crypto from 'node:crypto';
import { getUser, listMembers, workspaceOwnerId } from './auth.js';
import { homeDb, type Database } from './db/database.js';
import { readSetting, writeSetting } from './db/settings.js';
import { deirHome } from './paths.js';
import { roleIn, type Principal } from './permissions.js';
import { sha256 } from './util/hash.js';

export const LINK_CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_OPEN_LINK_CODES = 5;
export const ROTATE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const UNUSED_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const ROTATE_GRACE_MS = 10 * 60 * 1000;
export const LINK_CODE_PREFIX = 'deir_lc_';
export const DEVICE_TOKEN_PREFIX = 'deir_dt_';

/** A device as the Devices page shows it: never a token or its hash. */
export interface DeviceInfo {
  id: string;
  user: { id: string; name: string };
  name: string;
  platform: string;
  deir_version: string;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
  revoked_at: string | null;
}

interface DeviceRow {
  [k: string]: string | null;
  id: string;
  user_id: string;
  name: string;
  platform: string;
  deir_version: string;
  token_hash: string;
  token_issued_at: string;
  prev_token_hash: string | null;
  prev_valid_until: string | null;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
  revoked_at: string | null;
}

/** Why a device token was refused. One answer for wrong and unknown tokens, so nothing is learned from it. */
export type DeviceRefusal = 'device_token_invalid' | 'device_revoked' | 'device_token_expired';

export class DeviceAuthError extends Error {
  constructor(readonly code: DeviceRefusal) {
    super(code === 'device_revoked' ? 'this device was revoked on the server; link it again' : code === 'device_token_expired' ? 'this device token was not used for 90 days and stopped working; link the laptop again' : 'missing or wrong device token');
    this.name = 'DeviceAuthError';
  }
}

/** A link code that is wrong, used or expired: the same answer for all three. */
export class LinkCodeInvalidError extends Error {
  constructor() {
    super('this link code is not valid, was used already, or has expired; make a new one on the server');
    this.name = 'LinkCodeInvalidError';
  }
}

export class TooManyLinkCodesError extends Error {
  constructor() {
    super(`at most ${MAX_OPEN_LINK_CODES} open link codes; use one or wait until they expire (10 minutes)`);
    this.name = 'TooManyLinkCodesError';
  }
}

const db = (home: string): Database => homeDb(home);
const iso = (ms: number) => new Date(ms).toISOString();

// Crockford base32 without I, L, O, U: easy to read aloud and to type.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 80 random bits as four groups of four (deir_lc_7Q2K-M9XD-4PRT-ZW3H). */
function newLinkCode(): string {
  const bytes = crypto.randomBytes(10);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += CODE_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return LINK_CODE_PREFIX + (out.match(/.{4}/g) ?? []).join('-');
}

/** A typed code in its one stored form: prefix optional, case, spaces and dashes ignored. */
export function normalizeLinkCode(code: string): string {
  const body = code.trim().replace(/^deir_lc_/i, '').replace(/[\s-]/g, '').toUpperCase();
  return /^[0-9A-Z]{16}$/.test(body) ? body : '';
}

function newDeviceToken(): string {
  return DEVICE_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
}

/** This server's id, made once: the laptop keeps it to know which server it is linked to. */
export function serverId(home: string = deirHome()): string {
  const v = readSetting(home, 'server:id');
  if (typeof v === 'string' && v) return v;
  const id = `srv-${crypto.randomBytes(8).toString('hex')}`;
  writeSetting(home, 'server:id', id);
  return id;
}

/** A new link code for `userId`, shown once. Only its sha256 is stored. */
export function createLinkCode(userId: string, home: string = deirHome(), now = Date.now()): { code: string; expires_at: string } {
  const d = db(home);
  return d.transaction(() => {
    d.run('DELETE FROM device_link_codes WHERE expires_at <= ? OR used_at IS NOT NULL', iso(now - 24 * 60 * 60 * 1000));
    const open = d.get<{ n: number }>('SELECT count(*) AS n FROM device_link_codes WHERE user_id = ? AND used_at IS NULL AND expires_at > ?', userId, iso(now));
    if ((open?.n ?? 0) >= MAX_OPEN_LINK_CODES) throw new TooManyLinkCodesError();
    const code = newLinkCode();
    const expires_at = iso(now + LINK_CODE_TTL_MS);
    d.run('INSERT INTO device_link_codes (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(normalizeLinkCode(code)), userId, iso(now), expires_at);
    return { code, expires_at };
  });
}

/** What a laptop says about itself when it links. Cut to sane lengths; never trusted for anything else. */
export interface DeviceMeta {
  device_name: string;
  platform: string;
  deir_version: string;
}

const clean = (v: string, max: number) => v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);

/**
 * Trades a link code for a new device and its token (shown once). The code is marked used in the same
 * transaction, so two laptops racing with one code get one device.
 */
export function redeemLinkCode(
  code: string,
  meta: DeviceMeta,
  home: string = deirHome(),
  now = Date.now(),
): { device_id: string; token: string; server_id: string; user: { id: string; name: string }; rotate_after: string } {
  const normalized = normalizeLinkCode(code);
  if (!normalized) throw new LinkCodeInvalidError();
  const hash = sha256(normalized);
  const d = db(home);
  const sid = serverId(home);
  return d.transaction(() => {
    const row = d.get<{ code_hash: string; user_id: string }>('SELECT code_hash, user_id FROM device_link_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?', hash, iso(now));
    if (!row || !crypto.timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(hash))) throw new LinkCodeInvalidError();
    const user = getUser(row.user_id, home);
    if (!user) throw new LinkCodeInvalidError();
    if (d.run('UPDATE device_link_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL', iso(now), hash) !== 1) throw new LinkCodeInvalidError();
    const token = newDeviceToken();
    const id = `dev-${crypto.randomBytes(8).toString('hex')}`;
    d.run(
      'INSERT INTO devices (id, user_id, name, platform, deir_version, token_hash, token_issued_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, user.id, clean(meta.device_name, 80) || 'laptop', clean(meta.platform, 32) || 'unknown', clean(meta.deir_version, 32) || 'unknown', sha256(token), iso(now), iso(now),
    );
    return { device_id: id, token, server_id: sid, user: { id: user.id, name: user.name }, rotate_after: iso(now + ROTATE_AFTER_MS) };
  });
}

const sameHash = (a: string | null, b: string) => a !== null && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The device of a token, or DeviceAuthError. Records when and from where it was last used. The first use
 * of a rotated token ends the old one's grace window.
 */
export function authenticateDevice(token: string, ip: string, home: string = deirHome(), now = Date.now()): { id: string; user_id: string; name: string } {
  if (!token.startsWith(DEVICE_TOKEN_PREFIX)) throw new DeviceAuthError('device_token_invalid');
  const hash = sha256(token);
  const d = db(home);
  return d.transaction(() => {
    let row = d.get<DeviceRow>('SELECT * FROM devices WHERE token_hash = ?', hash);
    let current = true;
    if (!row || !sameHash(row.token_hash, hash)) {
      row = d.get<DeviceRow>('SELECT * FROM devices WHERE prev_token_hash = ?', hash);
      current = false;
      if (!row || !sameHash(row.prev_token_hash, hash)) throw new DeviceAuthError('device_token_invalid');
    }
    if (row.revoked_at) throw new DeviceAuthError('device_revoked');
    if (!current && !(row.prev_valid_until && Date.parse(row.prev_valid_until) > now)) throw new DeviceAuthError('device_token_invalid');
    const lastUse = Math.max(Date.parse(row.last_seen_at ?? row.token_issued_at), Date.parse(row.token_issued_at));
    if (now - lastUse > UNUSED_TOKEN_TTL_MS) throw new DeviceAuthError('device_token_expired');
    if (!getUser(row.user_id, home)) throw new DeviceAuthError('device_token_invalid');
    if (current && row.prev_token_hash) d.run('UPDATE devices SET prev_token_hash = NULL, prev_valid_until = NULL WHERE id = ?', row.id);
    d.run('UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?', iso(now), ip.slice(0, 64), row.id);
    return { id: row.id, user_id: row.user_id, name: row.name };
  });
}

/** A new token for a device (shown once); the old one keeps working for the grace window. */
export function rotateDeviceToken(deviceId: string, home: string = deirHome(), now = Date.now()): { token: string; rotate_after: string } {
  const d = db(home);
  return d.transaction(() => {
    const row = d.get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND revoked_at IS NULL', deviceId);
    if (!row) throw new DeviceAuthError('device_revoked');
    const token = newDeviceToken();
    d.run(
      'UPDATE devices SET prev_token_hash = token_hash, prev_valid_until = ?, token_hash = ?, token_issued_at = ? WHERE id = ?',
      iso(now + ROTATE_GRACE_MS), sha256(token), iso(now), deviceId,
    );
    return { token, rotate_after: iso(now + ROTATE_AFTER_MS) };
  });
}

/** Revokes a device: its token (and any rotated one) stops at once. False when it was revoked already. */
export function revokeDevice(deviceId: string, by: string, home: string = deirHome(), now = Date.now()): boolean {
  return db(home).run('UPDATE devices SET revoked_at = ?, revoked_by = ?, prev_token_hash = NULL, prev_valid_until = NULL WHERE id = ? AND revoked_at IS NULL', iso(now), by, deviceId) === 1;
}

function info(row: DeviceRow, home: string): DeviceInfo {
  const user = getUser(row.user_id, home);
  return {
    id: row.id,
    user: { id: row.user_id, name: user?.name ?? row.user_id },
    name: row.name,
    platform: row.platform,
    deir_version: row.deir_version,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at,
    last_ip: row.last_ip,
    revoked_at: row.revoked_at,
  };
}

/** Role order: nobody sees or revokes the devices of someone ranked above them. */
const RANK: Record<string, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

/**
 * The users whose devices this person sees and may revoke: themselves; the workspace owner, everybody;
 * an owner or admin of an organization, its members ranked no higher than they are there (an admin never
 * reaches an owner's devices, and nobody but the workspace owner reaches the workspace owner's). null
 * means everybody.
 */
function deviceScope(viewer: Principal, home: string): Set<string> | null {
  if (viewer.workspaceOwner) return null;
  const top = workspaceOwnerId(home);
  const users = new Set([viewer.id]);
  for (const org of Object.keys(viewer.roles)) {
    const role = roleIn(viewer, org);
    if (role !== 'owner' && role !== 'admin') continue;
    for (const m of listMembers(org, home)) {
      if (m.userId === top || (RANK[m.role] ?? 0) > RANK[role]) continue;
      users.add(m.userId);
    }
  }
  return users;
}

/** The devices this person may see, newest first (revoked ones too, marked). */
export function listDevicesFor(viewer: Principal, home: string = deirHome()): DeviceInfo[] {
  const scope = deviceScope(viewer, home);
  return db(home)
    .all<DeviceRow>('SELECT * FROM devices ORDER BY created_at DESC, id')
    .filter((r) => !scope || scope.has(r.user_id))
    .map((r) => info(r, home));
}

/** One device, if this person may see it (else undefined: someone else's device is not even named). */
export function deviceFor(viewer: Principal, deviceId: string, home: string = deirHome()): DeviceInfo | undefined {
  const row = db(home).get<DeviceRow>('SELECT * FROM devices WHERE id = ?', deviceId);
  if (!row) return undefined;
  const scope = deviceScope(viewer, home);
  return !scope || scope.has(row.user_id) ? info(row, home) : undefined;
}

/**
 * A fixed-window counter kept in SQLite, so a restart does not reset it. Counts this hit and returns the
 * seconds to wait when the key is over `max` in the window, else 0.
 */
export function hitRateLimit(key: string, max: number, windowMs: number, home: string = deirHome(), now = Date.now()): number {
  const d = db(home);
  return d.transaction(() => {
    const row = d.get<{ count: number; window_start: number }>('SELECT count, window_start FROM rate_limits WHERE key = ?', key);
    if (!row || now - row.window_start >= windowMs) {
      d.run('INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = 1, window_start = excluded.window_start', key, now);
      return 0;
    }
    if (row.count >= max) return Math.max(1, Math.ceil((row.window_start + windowMs - now) / 1000));
    d.run('UPDATE rate_limits SET count = count + 1 WHERE key = ?', key);
    return 0;
  });
}
