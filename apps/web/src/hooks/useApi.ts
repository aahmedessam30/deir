import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/api';

export interface UseApi<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  /** Load again (keeps the old data on screen while loading; new deps do not). */
  reload: () => void;
}

/**
 * Load data once on mount and whenever `deps` change. A small stand-in for a data library:
 *
 *   const { data, error, loading, reload } = useApi(() => org.members(id), [id]);
 *
 * Pass `null` as the loader to wait (for example until a selection exists).
 */
export function useApi<T>(loader: (() => Promise<T>) | null, deps: readonly unknown[]): UseApi<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(loader !== null);
  const [tick, setTick] = useState(0);
  const load = useRef(loader);
  load.current = loader;
  const lastTick = useRef(tick);

  useEffect(() => {
    const fn = load.current;
    if (!fn) {
      setLoading(false);
      return;
    }
    let live = true;
    // New deps mean another thing to show (another project, another page): drop the old one's data, so the
    // screen never shows it under the new title. reload() keeps it on screen while loading.
    if (lastTick.current === tick) {
      setData(undefined);
      setError(null);
    }
    lastTick.current = tick;
    setLoading(true);
    fn().then(
      (d) => {
        if (!live) return;
        setData(d);
        setError(null);
        setLoading(false);
      },
      (e: unknown) => {
        if (!live) return;
        setError(errorMessage(e));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [...deps, tick, loader === null]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}
