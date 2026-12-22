// Notifications for "waits on you" and "blocked". Web Push through the service worker, so they reach a phone
// with the app closed: in server mode, and on a phone paired with this computer's office ("deir share").
// Otherwise (this computer in local mode, or a browser without push): notifications from the open tab, while
// a Deir tab is open. The rule for which events count matches the server's (push-notifier.ts).
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { currentLocale, t } from '../lib/i18n';
import { paths } from '../lib/paths';
import type { DeirStreamEvent } from '../lib/events';
import { swRegistration } from './register';

export type NotifyKind = 'waits' | 'blocked';

/** Which notification an event is, if any. */
export function notifyKindOf(e: Pick<DeirStreamEvent, 'type' | 'data'>): NotifyKind | null {
  const d = e.data ?? {};
  if (e.type === 'approval.requested') return 'waits';
  if (e.type === 'handoff') {
    if (d.status === 'blocked' || d.status === 'failed') return 'blocked';
    return d.to === 'human' ? 'waits' : null;
  }
  if (e.type === 'message' && d.kind === 'block') return 'blocked';
  return null;
}

export interface PushStatus {
  available: boolean;
  mode: 'local' | 'server';
  /** Local mode: true on a phone paired with this office ("deir share"). */
  phone?: boolean;
  public_key?: string;
  subscriptions?: number;
}

export const pushApi = {
  status: () => api<PushStatus>('/api/push'),
  subscribe: (sub: PushSubscriptionJSON) => api<{ subscribed: boolean }>('/api/push/subscriptions', { method: 'POST', body: { endpoint: sub.endpoint, keys: sub.keys, lang: currentLocale() } }),
  unsubscribe: (endpoint: string) => api<{ removed: boolean }>('/api/push/unsubscribe', { method: 'POST', body: { endpoint } }),
  test: () => api<{ sent: number; failed: number }>('/api/push/test', { method: 'POST', body: {} }),
};

/** True on a phone paired with the local office (asked once per page; false on this computer and in server mode). */
export function useOnPhone(mode: 'local' | 'server' | undefined): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    if (mode !== 'local') return;
    let live = true;
    void pushApi
      .status()
      .then((s) => live && setPhone(Boolean(s.available && s.phone)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [mode]);
  return phone;
}

/** True when this browser can take Web Push: a service worker, PushManager and notifications. */
export function pushSupported(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export const notificationsSupported = (): boolean => typeof window !== 'undefined' && 'Notification' in window;

/** The browser's notification permission, or 'unsupported'. */
export function permission(): NotificationPermission | 'unsupported' {
  return notificationsSupported() ? Notification.permission : 'unsupported';
}

const keyBytes = (b64u: string): Uint8Array<ArrayBuffer> => {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

/** This browser's push subscription, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await swRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Asks for permission, subscribes this browser and saves it on the server. */
export async function enablePush(publicKey: string): Promise<void> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('Notifications are blocked for this site. Allow them in the browser settings, then try again.'));
  const reg = await swRegistration();
  if (!reg) throw new Error(t('The app is still loading. Reload the page and try again.'));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  await pushApi.subscribe(sub.toJSON());
}

/** Removes this browser's subscription, here and on the server. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await pushApi.unsubscribe(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe();
}

// ---- Notifications from the open tab ----

const TAB_KEY = 'deir.notify.tab';
const tabListeners = new Set<() => void>();

export function tabNotificationsOn(): boolean {
  try {
    return window.localStorage.getItem(TAB_KEY) === 'on' && permission() === 'granted';
  } catch {
    return false;
  }
}

export async function setTabNotifications(on: boolean): Promise<void> {
  if (on && (await Notification.requestPermission()) !== 'granted') throw new Error(t('Notifications are blocked for this site. Allow them in the browser settings, then try again.'));
  try {
    if (on) window.localStorage.setItem(TAB_KEY, 'on');
    else window.localStorage.removeItem(TAB_KEY);
  } finally {
    tabListeners.forEach((l) => l());
  }
}

export function subscribeTabNotifications(cb: () => void): () => void {
  tabListeners.add(cb);
  return () => tabListeners.delete(cb);
}

/** Shows a notification from this tab (through the service worker where there is one: Android needs that). */
export async function showFromTab(title: string, body: string, url: string, tag: string): Promise<void> {
  const options: NotificationOptions = { body, tag, icon: '/assets/icons/deir-192.png', data: { url } };
  const reg = await swRegistration().catch(() => null);
  if (reg) {
    await reg.showNotification(title, options);
    return;
  }
  const n = new Notification(title, options);
  n.onclick = () => {
    window.focus();
    window.location.assign(url);
    n.close();
  };
}

/** The words and link of an event's notification. */
export function tabNotificationOf(kind: NotifyKind, e: DeirStreamEvent): { title: string; body: string; url: string; tag: string } {
  const where = e.feature ? `${e.project} · ${e.feature}` : e.project;
  const what = kind === 'blocked' ? t('An agent is blocked.') : e.type === 'approval.requested' ? t('An approval waits on you.') : t('Work is handed to you.');
  return {
    title: kind === 'blocked' ? t('Blocked') : t('Waits on you'),
    body: `${where}: ${what}`,
    url: e.type === 'approval.requested' ? paths.approvals() : paths.project(e.company, e.project),
    tag: `deir-${kind}-${e.company ?? ''}-${e.project}`,
  };
}
