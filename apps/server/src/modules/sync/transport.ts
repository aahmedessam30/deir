// How the laptop talks to its server's sync routes. SyncTransport is the seam the runner uses; the HTTP one
// sends the device token as a bearer token over HTTPS (plain HTTP only to this machine, as the link allows),
// never follows a redirect, and gives up on a call after 15 seconds. Tests pass their own transport.
import type { DownItem, Fetch, PushItem, PushResult, SyncProject } from '@deir/core';

/** A failed call. `status` 0: the network (no answer); `retryAfter`: seconds, from a 429. */
export class TransportError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter?: number) {
    super(message);
    this.name = 'TransportError';
  }
}

/**
 * The projects the server shares with this device. `accepts`: the extra payload fields it takes (SYNC_EXTRAS);
 * left out by an older server, which then gets the first payloads only.
 */
export type SharedProjects = (SyncProject & { name?: string; role?: string | null })[] & { accepts?: string[] };

/** The calls the runner makes. Each throws TransportError. */
export interface SyncTransport {
  projects(): Promise<SharedProjects>;
  push(items: PushItem[]): Promise<PushResult[]>;
  pull(cursor: number, limit?: number): Promise<{ items: DownItem[]; next_cursor: string | null }>;
  /** Holds the stream open and calls `onItem` per item, until `signal` aborts or the stream ends (resolves). */
  stream(cursor: number, onItem: (item: DownItem) => void, signal: AbortSignal): Promise<void>;
}

/** The heartbeat's one call: the device token, no body. Throws TransportError. */
export interface HeartbeatTransport {
  heartbeat(): Promise<void>;
}

export const CALL_TIMEOUT_MS = 15_000;

/** The HTTP transport of one link. `token` is read on every call, so a rotated token is picked up. */
export class HttpSyncTransport implements SyncTransport, HeartbeatTransport {
  constructor(
    private readonly base: string,
    private readonly token: () => string | undefined,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  private async call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const token = this.token();
    if (!token) throw new TransportError(401, 'not_linked', 'this laptop is not linked');
    if (this.base.startsWith('https:') && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      throw new TransportError(0, 'tls_verification_off', 'NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks; unset it to talk to a server');
    }
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: path.endsWith('/stream') ? 'text/event-stream' : 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (e) {
      throw new TransportError(0, 'server_unreachable', `cannot reach the server (${e instanceof Error ? e.message : String(e)})`);
    }
    if (res.ok) return res;
    let code = `http_${res.status}`;
    let message = `the server answered ${res.status}`;
    try {
      const e = ((await res.json()) as { error?: { code?: string; message?: string } }).error;
      if (e?.code) code = e.code;
      if (e?.message) message = e.message;
    } catch {
      // not JSON
    }
    const retry = Number(res.headers.get('retry-after'));
    throw new TransportError(res.status, code, message, Number.isFinite(retry) && retry > 0 ? retry : undefined);
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.call(method, path, body);
    try {
      return (await res.json()) as T;
    } catch {
      throw new TransportError(502, 'server_answer_invalid', 'the server answered with something that is not JSON');
    }
  }

  async projects(): Promise<SharedProjects> {
    const answer = await this.json<{ projects?: SharedProjects; accepts?: unknown }>('GET', '/api/sync/projects');
    const accepts = Array.isArray(answer.accepts) ? answer.accepts.filter((x): x is string => typeof x === 'string') : [];
    return Object.assign([...(answer.projects ?? [])], { accepts });
  }

  async push(items: PushItem[]): Promise<PushResult[]> {
    return (await this.json<{ results: PushResult[] }>('POST', '/api/sync/push', { items })).results ?? [];
  }

  async pull(cursor: number, limit = 500): Promise<{ items: DownItem[]; next_cursor: string | null }> {
    return this.json('GET', `/api/sync/pull?cursor=${cursor}&limit=${limit}`);
  }

  async heartbeat(): Promise<void> {
    await this.call('POST', '/api/devices/heartbeat');
  }

  async stream(cursor: number, onItem: (item: DownItem) => void, signal: AbortSignal): Promise<void> {
    const res = await this.call('GET', `/api/sync/stream?cursor=${cursor}`, undefined, signal);
    if (!res.body) return;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(part, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
          const event = block.split('\n').find((l) => l.startsWith('event:'))?.slice(6).trim();
          if (event === 'item' && data) onItem(JSON.parse(data) as DownItem);
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      throw new TransportError(0, 'stream_dropped', `the stream from the server dropped (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}
