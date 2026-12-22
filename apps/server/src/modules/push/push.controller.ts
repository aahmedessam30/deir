// Push notifications for the signed-in person (server mode): the public VAPID key for the browser to subscribe
// with, saving and removing this browser's subscription, and a test notification. Each person reaches only
// their own subscriptions. In local mode push is not offered (the dashboard shows notifications in the open
// tab instead), so the writes answer server_mode_only.
import type { IncomingMessage } from 'node:http';
import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { asRecord, type Principal } from '@deir/core';
import { AppError } from '../../common/errors/app-error.js';
import { ownOrigin, User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';
import { deliver, testPayload } from './push-notifier.js';
import { addSubscription, endpointProblem, removeSubscription, subscriptionsOf, vapidKeys } from './push-store.js';

const B64U = /^[A-Za-z0-9_-]+$/;

function field(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || !v || v.length > max) throw new AppError(400, 'validation_failed', `${name} must be text of at most ${max} characters`);
  return v;
}

@Controller('api')
export class PushController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private serverOnly(): void {
    if (this.options.mode !== 'server') throw new AppError(409, 'server_mode_only', 'push notifications need a Deir server in server mode; in local mode the open tab shows them');
  }

  @Get('push')
  status(@User() user: Principal): unknown {
    if (this.options.mode !== 'server') return { available: false, mode: 'local' };
    return { available: true, mode: 'server', public_key: vapidKeys(this.options.home).publicKey, subscriptions: subscriptionsOf(user.id, this.options.home).length };
  }

  @Post('push/subscriptions')
  @HttpCode(201)
  subscribe(@User() user: Principal, @Req() req: IncomingMessage, @Body() raw: unknown): unknown {
    this.serverOnly();
    const body = asRecord(raw);
    const keys = asRecord(body.keys);
    const endpoint = field(body.endpoint, 'endpoint', 2048);
    const problem = endpointProblem(endpoint);
    if (problem) throw new AppError(400, 'push_endpoint_refused', problem);
    const p256dh = field(keys.p256dh, 'keys.p256dh', 200);
    const auth = field(keys.auth, 'keys.auth', 64);
    if (!B64U.test(p256dh) || Buffer.from(p256dh, 'base64url').length !== 65 || !B64U.test(auth) || Buffer.from(auth, 'base64url').length !== 16) {
      throw new AppError(400, 'validation_failed', 'keys must be the browser subscription keys (base64url)');
    }
    const lang = body.lang === 'ar' ? 'ar' : 'en';
    addSubscription(user.id, { endpoint, p256dh, auth, lang, origin: ownOrigin(req, this.options.trustProxy) }, this.options.home);
    return { subscribed: true, subscriptions: subscriptionsOf(user.id, this.options.home).length };
  }

  @Post('push/unsubscribe')
  @HttpCode(200)
  unsubscribe(@User() user: Principal, @Body() raw: unknown): unknown {
    this.serverOnly();
    const endpoint = field(asRecord(raw).endpoint, 'endpoint', 2048);
    return { removed: removeSubscription(user.id, endpoint, this.options.home) };
  }

  @Post('push/test')
  @HttpCode(200)
  async test(@User() user: Principal): Promise<unknown> {
    this.serverOnly();
    if (!subscriptionsOf(user.id, this.options.home).length) throw new AppError(409, 'push_not_subscribed', 'turn on notifications on this device first');
    return deliver(user.id, testPayload, this.options.home, this.options.pushFetch);
  }
}
