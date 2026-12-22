// Sync routes. On the server (device token): push what changed on a laptop, pull the decisions queued for
// it, or hold a stream of them open. Push and pull: 120 calls a minute per device; one open stream per
// device (a new one closes the old). On the laptop (local mode, the workspace owner): the sync status line of
// Settings (what waits, what the server refused, when it last went through). Never a token.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { hitRateLimit, homeDb, linkStatus, outboxStatus, type Database, type Principal } from '@deir/core';
import { AppError } from '../../common/errors/app-error.js';
import { HttpError } from '../../common/errors/http-error.js';
import { Device, User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';
import { acknowledge, downAfter, pullDown } from './down-queue.js';
import { BatchError, ingestPush, type SyncDevice } from './ingest.js';
import { syncState } from './sync.runner.js';

/** Push and pull calls allowed per device in the window. */
export const SYNC_LIMIT = { max: 120, windowMs: 60_000 };
/** The stream sends a comment this often, so proxies keep it open. */
export const PING_MS = 25_000;

const cursorOf = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
};

@Controller('api')
export class SyncController {
  /** The open stream of each device: a new one closes the old. */
  readonly #streams = new Map<string, () => void>();

  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  /** The DEIR_HOME database, where the devices are. */
  private get db(): Database {
    return homeDb(this.options.home);
  }

  private limit(device: SyncDevice): void {
    const wait = hitRateLimit(`sync:${device.id}`, SYNC_LIMIT.max, SYNC_LIMIT.windowMs, this.options.home);
    if (wait) throw new HttpError(429, `too many sync calls; try again in ${wait} seconds`, wait);
  }

  @Post('sync/push')
  @HttpCode(200)
  push(@User() user: Principal, @Device() device: SyncDevice, @Body() body: unknown): unknown {
    this.limit(device);
    try {
      return { results: ingestPush(this.db, this.options.home, user, device, body) };
    } catch (e) {
      if (e instanceof BatchError) throw new AppError(400, e.code, e.message);
      throw e;
    }
  }

  @Get('sync/pull')
  pull(@Device() device: SyncDevice, @Query('cursor') cursor?: string, @Query('limit') limit?: string): unknown {
    this.limit(device);
    return pullDown(this.db, device.id, cursorOf(cursor), limit === undefined ? 100 : Number(limit));
  }

  @Get('sync/stream')
  async stream(@Device() device: SyncDevice, @Req() req: IncomingMessage, @Res() res: ServerResponse, @Query('cursor') query?: string): Promise<void> {
    this.#streams.get(device.id)?.();
    let open = true;
    const close = () => {
      if (!open) return;
      open = false;
      res.end();
    };
    this.#streams.set(device.id, close);
    res.on('close', () => {
      open = false;
      if (this.#streams.get(device.id) === close) this.#streams.delete(device.id);
    });
    let cursor = cursorOf(req.headers['last-event-id'] ?? query);
    acknowledge(this.db, device.id, cursor);
    res.statusCode = 200;
    res.setHeader('content-type', 'text/event-stream');
    res.setHeader('connection', 'keep-alive');
    res.flushHeaders();
    res.write(': ready\n\n');
    let lastPing = Date.now();
    while (open) {
      // A device revoked while its stream is open is cut off at once.
      if (this.db.get('SELECT 1 AS x FROM devices WHERE id = ? AND revoked_at IS NULL', device.id) === undefined) break;
      for (const item of downAfter(this.db, device.id, cursor)) {
        if (!open) break;
        res.write(`id: ${item.seq}\nevent: item\ndata: ${JSON.stringify(item)}\n\n`);
        cursor = item.seq;
      }
      if (Date.now() - lastPing >= PING_MS) {
        res.write(': ping\n\n');
        lastPing = Date.now();
      }
      await sleep(this.options.pollMs);
    }
    close();
  }

  // The laptop's own sync status (Settings): local mode, the workspace owner.
  @Get('sync/status')
  status(@User() user: Principal): unknown {
    if (this.options.mode !== 'local') throw new HttpError(409, 'the server receives laptops; its own sync status is on the Devices page', undefined, undefined, 'local_mode_only');
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner sees the sync status');
    const link = linkStatus(this.options.home);
    return { linked: link.linked, link_state: link.state, ...syncState(this.options.home), outbox: outboxStatus(this.options.home) };
  }
}
