// Push notifications for this device: the public VAPID key for the browser to subscribe with, saving and
// removing this browser's subscription, and a test notification. Server mode: for the signed-in person, each
// reaching only their own subscriptions. Local mode: for a paired phone on the share listener ("deir
// share"), each phone its own; this computer's own browser shows notifications from the open tab instead,
// so there the writes answer push_phone_only.
import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { asRecord, type Principal } from '@deir/core';
import { AppError } from '../../common/errors/app-error.js';
import { ownOrigin, User, type DeirRequest } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';
import { deliver, testPayload } from './push-notifier.js';
import { addSubscription, endpointProblem, phoneHolder, removeSubscription, subscriptionsOf, vapidKeys } from './push-store.js';

const B64U = /^[A-Za-z0-9_-]+$/;

function field(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || !v || v.length > max) throw new AppError(400, 'validation_failed', `${name} must be text of at most ${max} characters`);
  return v;
}

@Controller('api')
export class PushController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  /** Whose subscriptions this request reaches: the signed-in person (server mode) or the paired phone (local mode). */
  private holder(user: Principal, req: DeirRequest): string {
    if (this.options.mode === 'server') return user.id;
    if (req.phone) return phoneHolder(req.phone.id);
    throw new AppError(409, 'push_phone_only', 'in local mode push notifications are for a paired phone ("deir share"); this computer shows them from the open tab');
  }

  @Get('push')
  status(@User() user: Principal, @Req() req: DeirRequest): unknown {
    if (this.options.mode !== 'server' && !req.phone) return { available: false, mode: 'local' };
    const holder = this.holder(user, req);
    return {
      available: true,
      mode: this.options.mode,
      ...(req.phone ? { phone: true } : {}),
      public_key: vapidKeys(this.options.home).publicKey,
      subscriptions: subscriptionsOf(holder, this.options.home).length,
    };
  }

  @Post('push/subscriptions')
  @HttpCode(201)
  subscribe(@User() user: Principal, @Req() req: DeirRequest, @Body() raw: unknown): unknown {
    const holder = this.holder(user, req);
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
    addSubscription(holder, { endpoint, p256dh, auth, lang, origin: ownOrigin(req, this.options.trustProxy) }, this.options.home);
    return { subscribed: true, subscriptions: subscriptionsOf(holder, this.options.home).length };
  }

  @Post('push/unsubscribe')
  @HttpCode(200)
  unsubscribe(@User() user: Principal, @Req() req: DeirRequest, @Body() raw: unknown): unknown {
    const holder = this.holder(user, req);
    const endpoint = field(asRecord(raw).endpoint, 'endpoint', 2048);
    return { removed: removeSubscription(holder, endpoint, this.options.home) };
  }

  @Post('push/test')
  @HttpCode(200)
  async test(@User() user: Principal, @Req() req: DeirRequest): Promise<unknown> {
    const holder = this.holder(user, req);
    if (!subscriptionsOf(holder, this.options.home).length) throw new AppError(409, 'push_not_subscribed', 'turn on notifications on this device first');
    return deliver(holder, testPayload, this.options.home, this.options.pushFetch);
  }
}
