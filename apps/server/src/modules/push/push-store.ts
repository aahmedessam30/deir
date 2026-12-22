// Push notifications, what the server keeps (server mode): the VAPID key pair, made on first start and kept in
// the settings table of DEIR_HOME/deir.db, and each person's push subscriptions under their own key. A
// subscription's endpoint must be a known push service over HTTPS, so the server never posts to an address a
// browser made up.
import { homeDb, listUsers } from '@deir/core';
import { generateVapidKeys, type PushTarget, type VapidKeys } from './web-push.js';

const VAPID_KEY = 'push.vapid';
const subsKey = (userId: string) => `push.subscriptions.${userId}`;

/** At most this many browsers per person; the oldest goes first. */
export const MAX_SUBSCRIPTIONS = 10;

/** The push services of Chrome, Edge, Firefox and Safari: an endpoint's host is one of these or under one. */
export const PUSH_SERVICE_HOSTS: readonly string[] = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];

export interface StoredSubscription extends PushTarget {
  /** The office's origin when the browser subscribed (the VAPID contact). */
  origin: string;
  /** The dashboard's language then: en or ar. */
  lang: 'en' | 'ar';
  created_at: string;
}

function read(home: string, key: string): unknown {
  const row = homeDb(home).get<{ value_json: string }>('SELECT value_json FROM settings WHERE key = ?', key);
  return row ? (JSON.parse(row.value_json) as unknown) : undefined;
}

function write(home: string, key: string, value: unknown): void {
  homeDb(home).run(
    'INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
    key, JSON.stringify(value), new Date().toISOString(),
  );
}

/** The VAPID keys, made and stored the first time they are needed. */
export function vapidKeys(home: string): VapidKeys {
  const stored = read(home, VAPID_KEY) as Partial<VapidKeys> | undefined;
  if (stored?.publicKey && stored.privateJwk) return { publicKey: stored.publicKey, privateJwk: stored.privateJwk };
  const keys = generateVapidKeys();
  write(home, VAPID_KEY, keys);
  return keys;
}

/** '' when the endpoint is a push service address over HTTPS, else why not. */
export function endpointProblem(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return 'endpoint must be a URL';
  }
  if (url.protocol !== 'https:') return 'endpoint must use https';
  if (url.username || url.password || url.port) return 'endpoint must be a plain push service address';
  const host = url.hostname.toLowerCase();
  if (!PUSH_SERVICE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return 'endpoint is not a known push service';
  return '';
}

/** This person's subscriptions. */
export function subscriptionsOf(userId: string, home: string): StoredSubscription[] {
  const v = read(home, subsKey(userId));
  return Array.isArray(v) ? (v as StoredSubscription[]) : [];
}

/** Saves a browser's subscription for this person (and takes it off anybody else who had that browser). */
export function addSubscription(userId: string, sub: Omit<StoredSubscription, 'created_at'>, home: string): void {
  for (const u of listUsers(home)) {
    if (u.id !== userId) removeSubscription(u.id, sub.endpoint, home);
  }
  const rest = subscriptionsOf(userId, home).filter((s) => s.endpoint !== sub.endpoint);
  write(home, subsKey(userId), [...rest, { ...sub, created_at: new Date().toISOString() }].slice(-MAX_SUBSCRIPTIONS));
}

/** Removes a browser's subscription from this person. True when there was one. */
export function removeSubscription(userId: string, endpoint: string, home: string): boolean {
  const subs = subscriptionsOf(userId, home);
  const rest = subs.filter((s) => s.endpoint !== endpoint);
  if (rest.length === subs.length) return false;
  write(home, subsKey(userId), rest);
  return true;
}
