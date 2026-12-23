// Phone notifications for the two events a person must not miss: something waits on them (an approval, or
// work handed to a human) and an agent is blocked. Every few seconds the event stores of all projects are read
// past where they were. Server mode: each such event goes to the subscribed people who may act on it (an
// approval: those who may decide it; the rest: those who may read the project). Local mode: to every paired
// phone that turned notifications on ("deir share"); a revoked phone, or one unpaired for disuse, gets
// nothing and its subscriptions are dropped. The payload names the project and the feature only, never the
// approval's text.
import {
  allProjectRoots, allScopes, asRecord, asString, canProject, decideAction, eventStore, listCompanies, listPhones, listUsers, loadContext, orgOf, PHONE_UNUSED_TTL_MS, principalFor, touchPhone,
  type DeirEvent,
} from '@deir/core';
import { dropPhoneSubscriptions, phoneHolder, removeSubscription, subscriptionsOf, vapidKeys, type StoredSubscription } from './push-store.js';
import { fetchPush, sendPush, type PushFetch, type PushResult } from './web-push.js';

export type NotifyKind = 'waits' | 'blocked';

/** Which notification an event is, if any. */
export function notifyKindOf(e: Pick<DeirEvent, 'type' | 'data'>): NotifyKind | null {
  const d = asRecord(e.data);
  if (e.type === 'approval.requested') return 'waits';
  if (e.type === 'handoff') {
    const status = asString(d.status);
    if (status === 'blocked' || status === 'failed') return 'blocked';
    return asString(d.to) === 'human' ? 'waits' : null;
  }
  if (e.type === 'message' && asString(d.kind) === 'block') return 'blocked';
  return null;
}

/** What a notification says and opens. */
export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

const TEXT = {
  en: { waits: 'Waits on you', blocked: 'Blocked', approval: 'An approval waits on you.', handoff: 'Work is handed to you.', block: 'An agent is blocked.', test: 'Test notification', testBody: 'Notifications from Deir reach this device.' },
  ar: { waits: 'بانتظارك', blocked: 'متوقف', approval: 'طلب موافقة بانتظارك.', handoff: 'سُلِّم إليك عمل.', block: 'أحد الوكلاء متوقف.', test: 'إشعار تجريبي', testBody: 'تصل إشعارات دير إلى هذا الجهاز.' },
} as const;

const e = encodeURIComponent;

/** The notification for an event of a project, in a language. */
export function payloadFor(kind: NotifyKind, event: Pick<DeirEvent, 'type' | 'feature'>, org: string | null, project: string, lang: 'en' | 'ar'): PushPayload {
  const words = TEXT[lang];
  const projectPath = org ? `/orgs/${e(org)}/projects/${e(project)}` : `/projects/${e(project)}`;
  const where = event.feature ? `${project} · ${event.feature}` : project;
  const what = kind === 'blocked' ? words.block : event.type === 'approval.requested' ? words.approval : words.handoff;
  return {
    title: kind === 'blocked' ? words.blocked : words.waits,
    body: `${where}: ${what}`,
    url: event.type === 'approval.requested' ? '/approvals' : projectPath,
    tag: `deir-${kind}-${org ?? ''}-${project}`,
  };
}

export function testPayload(lang: 'en' | 'ar'): PushPayload {
  return { title: TEXT[lang].test, body: TEXT[lang].testBody, url: '/settings', tag: 'deir-test' };
}

/** The VAPID contact: the office's own https origin, else a placeholder address. */
const subjectOf = (s: StoredSubscription) => (s.origin.startsWith('https://') ? s.origin : 'mailto:deir@localhost');

/** Sends a payload to every browser of a person or phone; dead subscriptions are removed. A push that reaches a phone counts as its use. */
export async function deliver(userId: string, payload: (lang: 'en' | 'ar') => PushPayload, home: string, send: PushFetch = fetchPush): Promise<{ sent: number; failed: number }> {
  const keys = vapidKeys(home);
  let sent = 0;
  let failed = 0;
  for (const sub of subscriptionsOf(userId, home)) {
    const r: PushResult = await sendPush(sub, payload(sub.lang), keys, subjectOf(sub), send);
    if (r === 'sent') {
      sent++;
      if (userId.startsWith('phone:')) touchPhone(userId.slice('phone:'.length), home);
    } else {
      failed++;
      if (r === 'gone') removeSubscription(userId, sub.endpoint, home);
    }
  }
  return { sent, failed };
}

/** The paired phones that may still be reached: not revoked, and used within the last 30 days. */
export function livePhones(home: string, now = Date.now()): string[] {
  return listPhones(home)
    .filter((p) => now - Date.parse(p.last_seen_at ?? p.created_at) <= PHONE_UNUSED_TTL_MS)
    .map((p) => p.id);
}

/** Starts watching the event stores; the returned function stops it. The timer never keeps the process alive. */
export function startPushNotifier(home: string, opts: { everyMs?: number; send?: PushFetch; mode?: 'local' | 'server' } = {}): () => void {
  const mode = opts.mode ?? 'server';
  const offsets = new Map<string, number>();
  let running = false;
  const check = async () => {
    if (running) return;
    running = true;
    try {
      // Local mode with no phone to notify: nothing is read, and what happens meanwhile is not news later.
      if (mode === 'local' && !livePhones(home).some((id) => subscriptionsOf(phoneHolder(id), home).length)) {
        offsets.clear();
        return;
      }
      const contexts = allProjectRoots(home, allScopes(home, listCompanies(home))).map(({ entry }) => loadContext(entry.local_path ?? entry.path, home));
      const found: { kind: NotifyKind; event: DeirEvent; org: string | null; project: string }[] = [];
      for (const ctx of contexts) {
        const store = eventStore(ctx.project.root, home);
        const known = offsets.get(ctx.project.root);
        // Events from before the office started (or before a project appeared) are not news.
        if (known === undefined) {
          offsets.set(ctx.project.root, store.cursor());
          continue;
        }
        const { events, cursor } = store.after(known);
        offsets.set(ctx.project.root, cursor);
        for (const event of events) {
          const kind = notifyKindOf(event);
          if (kind) found.push({ kind, event, org: orgOf(ctx.company), project: ctx.project.id });
        }
      }
      if (!found.length) return;
      if (mode === 'local') {
        const phones = livePhones(home);
        dropPhoneSubscriptions(phones, home);
        for (const id of phones) {
          if (!subscriptionsOf(phoneHolder(id), home).length) continue;
          for (const f of found) await deliver(phoneHolder(id), (lang) => payloadFor(f.kind, f.event, f.org, f.project, lang), home, opts.send);
        }
        return;
      }
      for (const user of listUsers(home)) {
        if (!subscriptionsOf(user.id, home).length) continue;
        const principal = principalFor(user.id, home);
        if (!principal) continue;
        for (const f of found) {
          const action = f.event.type === 'approval.requested' ? decideAction(asString(f.event.data?.kind)) : 'read';
          if (!canProject(principal, action, f.org, f.project)) continue;
          await deliver(user.id, (lang) => payloadFor(f.kind, f.event, f.org, f.project, lang), home, opts.send);
        }
      }
    } catch {
      // a closed database or an unreadable project: the next check tries again
    } finally {
      running = false;
    }
  };
  void check();
  const timer = setInterval(() => void check(), opts.everyMs ?? 5000);
  timer.unref();
  return () => clearInterval(timer);
}
