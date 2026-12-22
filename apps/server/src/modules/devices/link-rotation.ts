// The local service's rotation check: while this laptop is linked, the device token is renewed when it is due
// (every 30 days). Checked soon after start and then every few hours; a refusal by the server marks the link
// "Unlinked by the server" (rotateIfDue). The timers never keep the process alive.
import { rotateIfDue, type Fetch } from '@deir/core';

export const ROTATION_CHECK_MS = 6 * 60 * 60 * 1000;

/** Starts the check; the returned function stops it. */
export function startLinkRotation(home: string, opts: { everyMs?: number; firstMs?: number; fetch?: Fetch } = {}): () => void {
  let running = false;
  const check = async () => {
    if (running) return;
    running = true;
    try {
      await rotateIfDue({ home, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    } catch {
      // an unreadable link or a closed database: the next check tries again
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void check(), opts.firstMs ?? 30_000);
  const every = setInterval(() => void check(), opts.everyMs ?? ROTATION_CHECK_MS);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
