// Opening the local office on a phone ("deir share"). While the owner runs "deir share", the office also
// listens on this computer's network address (https only); a phone pairs once by scanning a QR code that
// carries a one-time pairing code (5 minutes, single use, the 3 newest open), and gets a phone token of its
// own. Codes and tokens are stored as sha256 only. A phone token stops working when it is revoked, or when
// it is not used for 30 days. The running share writes DEIR_HOME/share/state.json, so the dashboard can
// show its addresses and stop it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeDb, type Database } from './db/database.js';
import { readSetting, writeSetting } from './db/settings.js';
import { deirHome } from './paths.js';
import { sha256 } from './util/hash.js';

export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const MAX_OPEN_PAIRING_CODES = 3;
export const MAX_PHONES = 10;
export const PHONE_UNUSED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const PHONE_TOKEN_PREFIX = 'deir_pt_';
/** The port "deir share" listens on unless told otherwise. */
export const SHARE_PORT = 4419;

/** A paired phone as the lists show it: never its token or the token's hash. */
export interface PhoneInfo {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
}

interface PhoneRow {
  [k: string]: string | null;
  id: string;
  name: string;
  token_hash: string;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
  revoked_at: string | null;
}

/** A pairing code that is wrong, used or expired: one answer for all three. */
export class PairingCodeInvalidError extends Error {
  constructor() {
    super('this pairing code is not valid, was used already, or has expired; show a new one on the computer');
    this.name = 'PairingCodeInvalidError';
  }
}

export class TooManyPhonesError extends Error {
  constructor() {
    super(`at most ${MAX_PHONES} paired phones; revoke one first (deir share revoke <id>)`);
    this.name = 'TooManyPhonesError';
  }
}

/** Why a phone token was refused. One answer for wrong, unknown and revoked tokens. */
export class PhoneAuthError extends Error {
  constructor(readonly code: 'phone_not_paired' | 'phone_token_expired') {
    super(code === 'phone_token_expired' ? 'this phone was not used for 30 days and was unpaired; scan a new code' : 'this phone is not paired (or was revoked); scan the code on the computer');
    this.name = 'PhoneAuthError';
  }
}

const db = (home: string): Database => homeDb(home);
const iso = (ms: number) => new Date(ms).toISOString();
const sameHash = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const clean = (v: string, max: number) => v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);

// Crockford base32 without I, L, O, U.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 100 random bits as 20 characters. */
function newPairingCode(): string {
  const bytes = crypto.randomBytes(13);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5 && out.length < 20) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

/** A pairing code in its one stored form (case, spaces and dashes ignored), or '' when it cannot be one. */
export function normalizePairingCode(code: string): string {
  const body = code.trim().replace(/[\s-]/g, '').toUpperCase();
  return /^[0-9A-Z]{20}$/.test(body) ? body : '';
}

/** A new pairing code, shown once (in the QR code). Only its sha256 is stored; the oldest open ones beyond the limit stop working. */
export function createPairingCode(home: string = deirHome(), now = Date.now()): { code: string; expires_at: string } {
  const d = db(home);
  return d.transaction(() => {
    d.run('DELETE FROM share_pairing_codes WHERE expires_at <= ? OR used_at IS NOT NULL', iso(now));
    // Codes of the same millisecond: SQLite knows which came last, the others go by the hash.
    const newest = d.all<{ code_hash: string }>(`SELECT code_hash FROM share_pairing_codes ORDER BY created_at DESC, ${d.driver === 'sqlite' ? 'rowid' : 'code_hash'} DESC`);
    for (const old of newest.slice(MAX_OPEN_PAIRING_CODES - 1)) d.run('DELETE FROM share_pairing_codes WHERE code_hash = ?', old.code_hash);
    const code = newPairingCode();
    const expires_at = iso(now + PAIRING_TTL_MS);
    d.run('INSERT INTO share_pairing_codes (code_hash, created_at, expires_at) VALUES (?, ?, ?)', sha256(code), iso(now), expires_at);
    return { code, expires_at };
  });
}

const info = (r: PhoneRow): PhoneInfo => ({ id: r.id, name: r.name, created_at: r.created_at, last_seen_at: r.last_seen_at, last_ip: r.last_ip });

/**
 * Trades a pairing code for a new phone and its token (shown once, as a cookie). The code is marked used in
 * the same transaction, so two phones racing with one code get one phone.
 */
export function redeemPairingCode(code: string, name: string, ip: string, home: string = deirHome(), now = Date.now()): { phone: PhoneInfo; token: string } {
  const normalized = normalizePairingCode(code);
  if (!normalized) throw new PairingCodeInvalidError();
  const hash = sha256(normalized);
  const d = db(home);
  return d.transaction(() => {
    const row = d.get<{ code_hash: string }>('SELECT code_hash FROM share_pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?', hash, iso(now));
    if (!row || !sameHash(row.code_hash, hash)) throw new PairingCodeInvalidError();
    const phones = d.get<{ n: number }>('SELECT count(*) AS n FROM share_phones WHERE revoked_at IS NULL');
    if ((phones?.n ?? 0) >= MAX_PHONES) throw new TooManyPhonesError();
    if (d.run('UPDATE share_pairing_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL', iso(now), hash) !== 1) throw new PairingCodeInvalidError();
    const token = PHONE_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const id = `ph-${crypto.randomBytes(6).toString('hex')}`;
    d.run('INSERT INTO share_phones (id, name, token_hash, created_at, last_seen_at, last_ip) VALUES (?, ?, ?, ?, ?, ?)', id, clean(name, 60) || 'Phone', sha256(token), iso(now), iso(now), clean(ip, 64));
    return { phone: { id, name: clean(name, 60) || 'Phone', created_at: iso(now), last_seen_at: iso(now), last_ip: clean(ip, 64) }, token };
  });
}

/** The phone of a token, or PhoneAuthError. Records when and from where it was last used. */
export function authenticatePhone(token: string, ip: string, home: string = deirHome(), now = Date.now()): PhoneInfo {
  if (!token.startsWith(PHONE_TOKEN_PREFIX)) throw new PhoneAuthError('phone_not_paired');
  const hash = sha256(token);
  const d = db(home);
  return d.transaction(() => {
    const row = d.get<PhoneRow>('SELECT * FROM share_phones WHERE token_hash = ?', hash);
    if (!row || !sameHash(row.token_hash, hash) || row.revoked_at) throw new PhoneAuthError('phone_not_paired');
    if (now - Date.parse(row.last_seen_at ?? row.created_at) > PHONE_UNUSED_TTL_MS) throw new PhoneAuthError('phone_token_expired');
    d.run('UPDATE share_phones SET last_seen_at = ?, last_ip = ? WHERE id = ?', iso(now), clean(ip, 64), row.id);
    return info({ ...row, last_seen_at: iso(now), last_ip: clean(ip, 64) });
  });
}

/** Counts as use of a paired phone (a push notification reached it): it is not unpaired for disuse. */
export function touchPhone(id: string, home: string = deirHome(), now = Date.now()): boolean {
  return db(home).run('UPDATE share_phones SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL', iso(now), id) === 1;
}

/** The paired phones (revoked ones are left out), newest first. */
export function listPhones(home: string = deirHome()): PhoneInfo[] {
  return db(home).all<PhoneRow>('SELECT * FROM share_phones WHERE revoked_at IS NULL ORDER BY created_at DESC, id').map(info);
}

/** Unpairs a phone at once. False when there is no such paired phone. */
export function revokePhone(id: string, home: string = deirHome(), now = Date.now()): boolean {
  return db(home).run('UPDATE share_phones SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', iso(now), id) === 1;
}

// ---- the running share ----

/** One address the share listens on: the local network, or a tailnet (Tailscale, installed by the user). */
export interface ShareAddress {
  kind: 'lan' | 'tailscale';
  /** What the link names: an IPv4 address, or the computer's Tailscale name (with a Tailscale certificate). */
  host: string;
  /** The address listened on, when `host` is a name. */
  bind?: string;
}

/** What a running "deir share" writes for the dashboard and "deir share stop". */
export interface ShareState {
  pid: number;
  port: number;
  addresses: ShareAddress[];
  started_at: string;
  /** SHA-256 fingerprint of the certificate the share serves. */
  fingerprint: string;
  /** 'office' when the running office keeps sharing ("deir share --keep"); a "deir share" terminal otherwise. */
  by?: 'office' | 'terminal';
  /** The network addresses the office shared on before this computer's address changed. */
  moved_from?: string[];
}

/** "deir share --keep": the office shares whenever it runs, on this port, until "deir share stop". */
export interface ShareKeep {
  port: number;
  tailscale: boolean;
  /** Also (or, without Tailscale, only) the home network: "deir share --keep --lan". */
  lan?: boolean;
  /** The network addresses it shared on last (so a change of address can be told). */
  last_hosts?: string[];
}

const KEEP_KEY = 'share:keep';

/** The kept share, or null when sharing is not kept on. */
export function shareKeep(home: string = deirHome()): ShareKeep | null {
  const v = readSetting(home, KEEP_KEY) as Partial<ShareKeep> | null | undefined;
  if (!v || typeof v.port !== 'number' || !Number.isInteger(v.port) || v.port < 1 || v.port > 65535) return null;
  return { port: v.port, tailscale: v.tailscale !== false, ...(v.lan === true ? { lan: true } : {}), ...(Array.isArray(v.last_hosts) ? { last_hosts: v.last_hosts.filter((h): h is string => typeof h === 'string') } : {}) };
}

/** Keeps sharing on (with its port), or turns it off (null). */
export function setShareKeep(value: ShareKeep | null, home: string = deirHome()): void {
  writeSetting(home, KEEP_KEY, value);
}

export function shareDir(home: string = deirHome()): string {
  return path.join(home, 'share');
}

const stateFile = (home: string) => path.join(shareDir(home), 'state.json');

/** True while a process with this id runs. */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function writeShareState(state: ShareState, home: string = deirHome()): void {
  fs.mkdirSync(shareDir(home), { recursive: true });
  fs.writeFileSync(stateFile(home), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/** The running share, or null (none, or its process is gone). */
export function readShareState(home: string = deirHome()): ShareState | null {
  let s: ShareState;
  try {
    s = JSON.parse(fs.readFileSync(stateFile(home), 'utf8')) as ShareState;
  } catch {
    return null;
  }
  if (!s || typeof s.pid !== 'number' || !Array.isArray(s.addresses) || !processAlive(s.pid)) return null;
  return s;
}

/** Removes the state file (when `pid` is given, only if it is that process's). */
export function clearShareState(home: string = deirHome(), pid?: number): void {
  try {
    if (pid !== undefined) {
      const s = JSON.parse(fs.readFileSync(stateFile(home), 'utf8')) as Partial<ShareState>;
      if (s.pid !== pid) return;
    }
    fs.rmSync(stateFile(home), { force: true });
  } catch {
    // nothing to clear
  }
}

/** True while the state file names this process (it is removed to ask the share to stop). */
export function shareStillWanted(pid: number, home: string = deirHome()): boolean {
  try {
    return (JSON.parse(fs.readFileSync(stateFile(home), 'utf8')) as Partial<ShareState>).pid === pid;
  } catch {
    return false;
  }
}

/** The pairing link of an address: the code travels in the fragment, so it is never sent in a request line. */
export function pairingUrl(address: ShareAddress, port: number, code: string): string {
  return `https://${address.host}:${port}/pair#code=${code}`;
}

const octets = (ip: string) => ip.split('.').map(Number);

/** A private IPv4 address of a local network (10/8, 172.16/12, 192.168/16). */
export function isPrivateLan(ip: string): boolean {
  const [a, b] = octets(ip);
  return a === 10 || (a === 172 && b !== undefined && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** An address in 100.64.0.0/10, the range a tailnet hands out. */
export function isTailnet(ip: string): boolean {
  const [a, b] = octets(ip);
  return a === 100 && b !== undefined && b >= 64 && b <= 127;
}

const VIRTUAL = /docker|^br-|^veth|vEthernet|WSL|Hyper-V|VirtualBox|vboxnet|VMware|vmnet|^virbr|^lxc|^lxd|^cni|^flannel/i;

/**
 * The addresses a share can listen on: the private IPv4 addresses of this computer's networks, and a
 * Tailscale address when Tailscale is installed and up (an interface named Tailscale, or a macOS utun, with
 * a 100.64/10 address). Virtual adapters (Docker, WSL, virtual machines) are left out: a phone cannot
 * reach them. Nothing is run to find them; the network interfaces are read.
 */
export function shareAddresses(ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): ShareAddress[] {
  const out: ShareAddress[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (VIRTUAL.test(name)) continue;
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4') continue;
      if (isTailnet(a.address) && /tailscale|^utun\d+$/i.test(name)) out.push({ kind: 'tailscale', host: a.address });
      else if (isPrivateLan(a.address)) out.push({ kind: 'lan', host: a.address });
    }
  }
  const seen = new Set<string>();
  return out.filter((a) => !seen.has(a.host) && seen.add(a.host)).sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'lan' ? -1 : 1));
}
