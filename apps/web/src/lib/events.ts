// One shared EventSource on /api/events for the whole app. The office sends:
//   event "ready": { projects: number } once the stream starts,
//   event "deir":  { company, project, at, type, actor?, feature?, data? } for each new project event.
// It opens when the first listener subscribes and closes when the last one leaves. When the stream drops
// (office restarted, laptop asleep, a 401/403) it reconnects with a growing delay, up to 30 seconds.
import { urlWithToken } from './api';

/** One project event, as the office streams it (core's DeirEvent plus where it happened). */
export interface DeirStreamEvent {
  company: string | null;
  project: string;
  at: string;
  type: string;
  actor?: string;
  feature?: string;
  /** The Claude Code session that caused it (hook events). */
  session?: string;
  data?: Record<string, unknown>;
}

export type EventsStatus = 'idle' | 'connecting' | 'open' | 'reconnecting';

type Listener = (e: DeirStreamEvent) => void;

const listeners = new Set<Listener>();
const statusListeners = new Set<() => void>();
let source: EventSource | null = null;
let status: EventsStatus = 'idle';
let retry = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function setStatus(next: EventsStatus): void {
  if (next === status) return;
  status = next;
  for (const l of statusListeners) l();
}

function open(): void {
  if (source || !listeners.size) return;
  setStatus(retry ? 'reconnecting' : 'connecting');
  const es = new EventSource(urlWithToken('/api/events'));
  source = es;
  es.addEventListener('ready', () => {
    retry = 0;
    setStatus('open');
  });
  es.addEventListener('deir', (msg) => {
    let data: DeirStreamEvent;
    try {
      data = JSON.parse((msg as MessageEvent<string>).data) as DeirStreamEvent;
    } catch {
      return;
    }
    for (const l of [...listeners]) l(data);
  });
  es.onerror = () => {
    // The browser retries by itself only on network errors; close and retry ourselves in every case so
    // a 401/403 or a closed stream also comes back, with backoff.
    es.close();
    if (source === es) source = null;
    if (!listeners.size) return setStatus('idle');
    setStatus('reconnecting');
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(retry, 5));
    retry++;
    timer = setTimeout(() => {
      timer = null;
      open();
    }, delay);
  };
}

function close(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  source?.close();
  source = null;
  retry = 0;
  setStatus('idle');
}

/** Listen to every project event. Returns the unsubscribe function. */
export function subscribeEvents(listener: Listener): () => void {
  listeners.add(listener);
  open();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) close();
  };
}

/** Follow the connection status (for useSyncExternalStore). */
export function subscribeStatus(cb: () => void): () => void {
  statusListeners.add(cb);
  return () => statusListeners.delete(cb);
}

export function eventsStatus(): EventsStatus {
  return status;
}

/** Close and reopen now (after signing in, or when the token changed). */
export function restartEvents(): void {
  const had = listeners.size > 0;
  close();
  if (had) open();
}
