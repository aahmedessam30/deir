import { useEffect, useRef, useSyncExternalStore } from 'react';
import { eventsStatus, subscribeEvents, subscribeStatus, type DeirStreamEvent, type EventsStatus } from '../lib/events';

export interface UseEvents {
  /** connecting, open, reconnecting (or idle when nothing listens). */
  status: EventsStatus;
}

/**
 * Live project events from /api/events (one shared EventSource with reconnect).
 *
 *   const { status } = useEvents((e) => { if (e.type === 'approval.requested') refetch(); });
 *
 * The handler may change between renders; the latest one is always called. Pass a filter to only get
 * some events (for example one project's). An event by itself renders nothing: only what the handler
 * changes does, so a busy stream does not redraw every listener.
 */
export function useEvents(onEvent?: (e: DeirStreamEvent) => void, filter?: (e: DeirStreamEvent) => boolean): UseEvents {
  const handler = useRef(onEvent);
  const accept = useRef(filter);
  handler.current = onEvent;
  accept.current = filter;
  useEffect(
    () =>
      subscribeEvents((e) => {
        if (accept.current && !accept.current(e)) return;
        handler.current?.(e);
      }),
    [],
  );
  const status = useSyncExternalStore(subscribeStatus, eventsStatus, eventsStatus);
  return { status };
}
