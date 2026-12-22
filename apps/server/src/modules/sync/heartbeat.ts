// The laptop's heartbeat, run by the local service: while the laptop is linked it tells the server it is
// online once a minute (POST /api/devices/heartbeat, the device token and nothing else), so the server's
// online dot stays right even when there is nothing to sync. A failed call waits longer each time (1, 2, 4
// minutes, up to 5, with jitter; a 429 waits for its Retry-After). A token the server refuses marks the link
// "Unlinked by the server", and nothing more is sent until the laptop is linked again. The first beat goes
// out on a timer, so starting the service never waits on the network.
import { isTokenRefusal, linkStatus, linkToken, markLinkStopped, type Fetch } from '@deir/core';
import { BACKOFF_MAX_MS } from './sync.runner.js';
import { HttpSyncTransport, TransportError, type HeartbeatTransport } from './transport.js';

export const HEARTBEAT_MS = 60_000;

export interface HeartbeatOptions {
  /** Default: HTTP to the linked server. */
  transport?: HeartbeatTransport;
  fetch?: Fetch;
  random?: () => number;
  /** Timers (tests pass fake ones). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** What one beat did: 'sent', 'not_linked' (nothing sent), 'stopped' (token refused) or 'retry'. */
export type BeatOutcome = 'sent' | 'not_linked' | 'stopped' | 'retry';

export class Heartbeat {
  readonly #home: string;
  readonly #opts: HeartbeatOptions;
  readonly #random: () => number;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (t: unknown) => void;
  #failures = 0;
  #timer: unknown;
  #stopped = true;

  constructor(home: string, opts: HeartbeatOptions = {}) {
    this.#home = home;
    this.#opts = opts;
    this.#random = opts.random ?? Math.random;
    this.#setTimer = opts.setTimer ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    });
    this.#clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  /** The wait after the n-th failure in a row: 1, 2, 4 minutes ... up to 5, give or take a fifth. */
  backoffMs(failures: number): number {
    const base = Math.min(HEARTBEAT_MS * 2 ** Math.max(0, failures - 1), BACKOFF_MAX_MS);
    return Math.min(BACKOFF_MAX_MS, Math.round(base * (0.8 + 0.4 * this.#random())));
  }

  /** One beat, and how long to wait before the next. */
  async beat(): Promise<{ outcome: BeatOutcome; delayMs: number }> {
    const link = linkStatus(this.#home);
    if (!link.linked) return { outcome: 'not_linked', delayMs: HEARTBEAT_MS };
    const transport = this.#opts.transport ?? new HttpSyncTransport(link.server_url!, () => linkToken(this.#home), this.#opts.fetch);
    try {
      await transport.heartbeat();
      this.#failures = 0;
      return { outcome: 'sent', delayMs: HEARTBEAT_MS };
    } catch (e) {
      const err = e instanceof TransportError ? e : new TransportError(0, 'heartbeat_failed', e instanceof Error ? e.message : String(e));
      if (err.status === 401 && isTokenRefusal(err.code)) {
        markLinkStopped(this.#home, err.code, err.message);
        this.#failures = 0;
        return { outcome: 'stopped', delayMs: HEARTBEAT_MS };
      }
      this.#failures++;
      return { outcome: 'retry', delayMs: err.status === 429 && err.retryAfter ? err.retryAfter * 1000 : this.backoffMs(this.#failures) };
    }
  }

  #schedule(ms: number): void {
    if (this.#stopped) return;
    this.#timer = this.#setTimer(() => {
      this.#timer = undefined;
      void this.#tick();
    }, ms);
  }

  async #tick(): Promise<void> {
    let delay = HEARTBEAT_MS;
    try {
      delay = (await this.beat()).delayMs;
    } catch {
      // a closed database while stopping: the next beat tries again
    }
    this.#schedule(delay);
  }

  start(): this {
    if (!this.#stopped) return this;
    this.#stopped = false;
    this.#schedule(0);
    return this;
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) this.#clearTimer(this.#timer);
    this.#timer = undefined;
  }
}

/** Starts the heartbeat for the local service; the returned function stops it. */
export function startHeartbeat(home: string, opts: HeartbeatOptions = {}): () => void {
  const hb = new Heartbeat(home, opts).start();
  return () => hb.stop();
}
