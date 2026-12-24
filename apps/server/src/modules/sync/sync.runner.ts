// The laptop's sync loop, run by the local service while the laptop is linked. Every cycle: send the history
// once after a link, refresh which projects the server shares (every few minutes), drain the outbox in
// batches of 500, and catch up on what the server queued for this device. Between cycles it holds the
// server's stream open, so a decision made on the server arrives within seconds.
//
// A network error, a timeout or a 5xx: the whole batch is tried again after 1 s, 2 s, 4 s ... up to 5 minutes,
// with jitter; a 429 waits for its Retry-After. Nothing is ever dropped from the outbox for a network reason.
// A token the server refuses (revoked, expired) stops the runner and the link shows "Unlinked by the server".
// The clock, the timers and the transport are injected, so the tests run it without waiting.
import {
  applyDownItems, downCursor, enqueueHistory, heavyItems, isTokenRefusal, linkStatus, linkToken, markLinkStopped, nextBatch, ProjectMatcher, pruneOutbox,
  readSetting, recordFailure, recordHeavySent, recordResults, releaseHeld, resetDownCursor, writeSetting, type DownItem, type Fetch, type SyncProject,
} from '@deir/core';
import { HttpSyncTransport, TransportError, type SyncTransport } from './transport.js';

export const CYCLE_MS = 2_000;
export const BACKOFF_FIRST_MS = 1_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
export const PROJECTS_EVERY_MS = 5 * 60_000;
export const PRUNE_EVERY_MS = 60 * 60_000;

const STATE = 'sync:state';
const DOWN_SERVER = 'sync:down_server';

/** What the runner last did, as Settings shows it. */
export interface SyncState {
  state: 'idle' | 'syncing' | 'retrying' | 'stopped';
  last_push_at?: string;
  last_pull_at?: string;
  last_error?: string;
  retry_at?: string;
  failures?: number;
}

/** The runner's last state (kept in deir.db, so the CLI and the dashboard read the same). */
export function syncState(home: string): SyncState {
  const v = readSetting(home, STATE);
  return v && typeof v === 'object' ? (v as SyncState) : { state: 'idle' };
}

export interface RunnerOptions {
  home: string;
  /** Default: HTTP to the linked server. */
  transport?: SyncTransport;
  fetch?: Fetch;
  now?: () => number;
  random?: () => number;
  /** Timers (tests pass fake ones). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  /** Hold the server's stream open between cycles (default true). */
  stream?: boolean;
}

/** What one cycle did, and when the next one should run. */
export interface CycleResult {
  outcome: 'not_linked' | 'stopped' | 'ok' | 'retry';
  pushed: number;
  pulled: number;
  delayMs: number;
}

export class SyncRunner {
  readonly #home: string;
  readonly #transport: SyncTransport | undefined;
  readonly #fetch: Fetch | undefined;
  readonly #now: () => number;
  readonly #random: () => number;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (t: unknown) => void;
  readonly #useStream: boolean;
  #failures = 0;
  #projects: SyncProject[] | undefined;
  #accepts: string[] = [];
  #projectsAt = 0;
  #prunedAt = 0;
  #timer: unknown;
  #running = false;
  #stopped = true;
  #stream: AbortController | undefined;

  constructor(opts: RunnerOptions) {
    this.#home = opts.home;
    this.#transport = opts.transport;
    this.#fetch = opts.fetch;
    this.#now = opts.now ?? Date.now;
    this.#random = opts.random ?? Math.random;
    this.#setTimer = opts.setTimer ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    });
    this.#clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
    this.#useStream = opts.stream ?? true;
  }

  #transportFor(serverUrl: string): SyncTransport {
    return this.#transport ?? new HttpSyncTransport(serverUrl, () => linkToken(this.#home), this.#fetch);
  }

  #save(patch: Partial<SyncState>): void {
    const prev = syncState(this.#home);
    const next = { ...prev, ...patch };
    for (const k of Object.keys(next) as (keyof SyncState)[]) if (next[k] === undefined) delete next[k];
    if (JSON.stringify(prev) !== JSON.stringify(next)) writeSetting(this.#home, STATE, next);
  }

  /** The wait after the n-th failure in a row: 1 s, 2 s, 4 s ... up to 5 minutes, give or take a fifth. */
  backoffMs(failures: number): number {
    const base = Math.min(BACKOFF_FIRST_MS * 2 ** Math.max(0, failures - 1), BACKOFF_MAX_MS);
    return Math.min(BACKOFF_MAX_MS, Math.round(base * (0.8 + 0.4 * this.#random())));
  }

  /** Applies down items in order (the cursor moves after each one). */
  #apply(items: DownItem[]): number {
    if (!items.length) return 0;
    applyDownItems(items, this.#home);
    this.#save({ last_pull_at: new Date(this.#now()).toISOString() });
    return items.length;
  }

  /** One cycle: history, projects, push until the outbox is empty, pull until caught up. */
  async runOnce(): Promise<CycleResult> {
    const link = linkStatus(this.#home);
    if (link.state === 'unlinked') return { outcome: 'not_linked', pushed: 0, pulled: 0, delayMs: CYCLE_MS };
    if (!link.linked) {
      this.#save({ state: 'stopped', last_error: link.last_error ?? 'unlinked by the server' });
      return { outcome: 'stopped', pushed: 0, pulled: 0, delayMs: CYCLE_MS };
    }
    const transport = this.#transportFor(link.server_url!);
    let pushed = 0;
    let pulled = 0;
    try {
      // A link to another server reads its queue from the start.
      if (readSetting(this.#home, DOWN_SERVER) !== link.server_id) {
        resetDownCursor(this.#home);
        writeSetting(this.#home, DOWN_SERVER, link.server_id);
      }
      enqueueHistory(this.#home, { server_id: link.server_id!, linked_at: link.linked_at! });
      const now = this.#now();
      if (!this.#projects || now - this.#projectsAt >= PROJECTS_EVERY_MS) {
        const shared = await transport.projects();
        const list = shared.map((p) => ({ org: p.org ?? null, id: p.id }));
        if (JSON.stringify(list) !== JSON.stringify(this.#projects)) releaseHeld(this.#home);
        this.#projects = list;
        this.#accepts = shared.accepts ?? [];
        this.#projectsAt = now;
      }
      const matcher = new ProjectMatcher(this.#projects, this.#home, this.#accepts);
      // The heavy lock first: the events behind it make open pages read it again.
      const locks = heavyItems(this.#home, link.device_id!, matcher, now);
      if (locks.length) {
        await transport.push(locks);
        recordHeavySent(this.#home, link.device_id!, locks);
      }
      for (;;) {
        const batch = nextBatch(this.#home, link.device_id!, matcher);
        if (!batch.items.length) break;
        let results;
        try {
          results = await transport.push(batch.items);
        } catch (e) {
          recordFailure(this.#home, batch, e instanceof Error ? e.message : String(e));
          throw e;
        }
        const r = recordResults(this.#home, batch, results, this.#now());
        // A project the user left on the server: ask again which projects are shared.
        if (results.some((x) => x.code === 'project_not_shared')) this.#projects = undefined;
        pushed += r.sent;
        this.#save({ last_push_at: new Date(this.#now()).toISOString() });
        if (r.sent + r.rejected === 0) break;
      }
      for (;;) {
        const page = await transport.pull(downCursor(this.#home));
        pulled += this.#apply(page.items);
        if (!page.next_cursor || !page.items.length) break;
      }
      if (now - this.#prunedAt >= PRUNE_EVERY_MS) {
        pruneOutbox(this.#home, now);
        this.#prunedAt = now;
      }
      this.#failures = 0;
      this.#save({ state: 'idle', last_error: undefined, retry_at: undefined, failures: undefined });
      return { outcome: 'ok', pushed, pulled, delayMs: CYCLE_MS };
    } catch (e) {
      return { ...this.#failed(e), pushed, pulled };
    }
  }

  #failed(e: unknown): Omit<CycleResult, 'pushed' | 'pulled'> {
    const err = e instanceof TransportError ? e : new TransportError(0, 'sync_failed', e instanceof Error ? e.message : String(e));
    if (err.status === 401 && isTokenRefusal(err.code)) {
      markLinkStopped(this.#home, err.code, err.message);
      this.#save({ state: 'stopped', last_error: err.message, retry_at: undefined });
      this.#stream?.abort();
      return { outcome: 'stopped', delayMs: CYCLE_MS };
    }
    this.#failures++;
    const delayMs = err.status === 429 && err.retryAfter ? err.retryAfter * 1000 : this.backoffMs(this.#failures);
    this.#save({ state: 'retrying', last_error: err.message, failures: this.#failures, retry_at: new Date(this.#now() + delayMs).toISOString() });
    return { outcome: 'retry', delayMs };
  }

  /** Holds the stream open while linked; a dropped stream reconnects after a pull, with the same backoff. */
  async #streamLoop(): Promise<void> {
    let drops = 0;
    while (!this.#stopped) {
      let link: ReturnType<typeof linkStatus> | undefined;
      try {
        link = linkStatus(this.#home);
      } catch {
        // the database does not answer now: look again later
      }
      if (!link?.linked) {
        await this.#pause(CYCLE_MS);
        continue;
      }
      const ac = new AbortController();
      this.#stream = ac;
      try {
        await this.#transportFor(link.server_url!).stream(downCursor(this.#home), (item) => {
          this.#apply([item]);
        }, ac.signal);
        drops = 0;
      } catch (e) {
        if (e instanceof TransportError && e.status === 401 && isTokenRefusal(e.code)) {
          try {
            this.#failed(e);
          } catch {
            // not recorded now; the next cycle gets the same refusal and records it
          }
          continue;
        }
        drops++;
      } finally {
        this.#stream = undefined;
      }
      if (this.#stopped) break;
      await this.#pause(drops ? this.backoffMs(drops) : BACKOFF_FIRST_MS);
      // Whatever came while the stream was down arrives with the next pull.
      this.kick();
    }
  }

  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = this.#setTimer(resolve, ms);
      if (this.#stopped) {
        this.#clearTimer(t);
        resolve();
      }
    });
  }

  #schedule(ms: number): void {
    if (this.#stopped) return;
    if (this.#timer !== undefined) this.#clearTimer(this.#timer);
    this.#timer = this.#setTimer(() => {
      this.#timer = undefined;
      void this.#cycle();
    }, ms);
  }

  async #cycle(): Promise<void> {
    if (this.#running || this.#stopped) return;
    this.#running = true;
    let delay = CYCLE_MS;
    try {
      delay = (await this.runOnce()).delayMs;
    } catch {
      // a closed database while stopping: the next cycle tries again
    } finally {
      this.#running = false;
    }
    this.#schedule(delay);
  }

  /** Runs a cycle soon (after a local write by the service). */
  kick(): void {
    if (!this.#running && this.#failures === 0) this.#schedule(0);
  }

  start(): this {
    if (!this.#stopped) return this;
    this.#stopped = false;
    this.#schedule(0);
    if (this.#useStream) void this.#streamLoop();
    return this;
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) this.#clearTimer(this.#timer);
    this.#timer = undefined;
    this.#stream?.abort();
  }
}

/** Starts the runner for the local service; the returned function stops it. */
export function startSyncRunner(home: string, opts: Omit<RunnerOptions, 'home'> = {}): () => void {
  const runner = new SyncRunner({ home, ...opts }).start();
  return () => runner.stop();
}
