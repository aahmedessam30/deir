import { useEffect, useState } from 'react';

/** The current time, refreshed every `intervalMs` while `running` (for "5 minutes ago" and timers). */
export function useNow(intervalMs = 30_000, running = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, running]);
  return now;
}
