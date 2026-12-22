// Server mode: which linked laptops are online (the server heard from them in the last two minutes). Read
// every minute, and again when the page comes back into view.
import { useEffect } from 'react';
import { useApi, type UseApi } from '../../hooks/useApi';
import { api } from '../../lib/api';

export interface LaptopPresence {
  id: string;
  name: string;
  /** The signed-in person's own laptop. */
  mine: boolean;
  online: boolean;
  last_seen_at: string | null;
}

export const presenceApi = {
  list: () => api<{ window_seconds: number; devices: LaptopPresence[] }>('/api/devices/online'),
};

const EVERY_MS = 60_000;

/** The laptops this person may see, with whether each is online; nothing is loaded when `enabled` is false. */
export function useLaptopPresence(enabled: boolean): UseApi<{ window_seconds: number; devices: LaptopPresence[] }> {
  const state = useApi(enabled ? () => presenceApi.list() : null, [enabled]);
  const { reload } = state;
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, reload]);
  return state;
}
