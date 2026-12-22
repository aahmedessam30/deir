import { useCallback } from 'react';
import { useEvents } from '../hooks/useEvents';
import type { DeirStreamEvent } from '../lib/events';
import { notifyKindOf, showFromTab, tabNotificationOf, tabNotificationsOn } from './notify';

/**
 * Notifications from the open tab (turned on in Settings): a new approval or handed-over work, and a blocked
 * agent, shown while the person looks elsewhere (another tab, another window).
 */
export function useTabNotifications(): void {
  const onEvent = useCallback((e: DeirStreamEvent) => {
    const kind = notifyKindOf(e);
    if (!kind || !tabNotificationsOn()) return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    const n = tabNotificationOf(kind, e);
    void showFromTab(n.title, n.body, n.url, n.tag).catch(() => undefined);
  }, []);
  useEvents(onEvent);
}
