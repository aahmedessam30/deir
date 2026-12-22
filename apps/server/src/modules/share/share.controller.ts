// Opening the office on a phone. On this computer's dashboard (the /share page and Settings, local mode): the
// running share, a pairing code with its QR codes, stopping the share, and the paired phones to revoke or
// send a test notification to. Starting a
// share is not here: only the owner starts it, with "deir share" in a terminal. On the share listener: a
// phone trades a one-time pairing code for its HttpOnly cookie (rate-limited).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import {
  asRecord, clearShareState, createPairingCode, encodeQr, hitRateLimit, listPhones, PairingCodeInvalidError, pairingUrl, qrRows, readShareState, redeemPairingCode,
  revokePhone, setShareKeep, shareKeep, TooManyPhonesError,
} from '@deir/core';
import { deliver, livePhones, testPayload } from '../push/push-notifier.js';
import { dropPhoneSubscriptions, phoneHolder, subscriptionsOf } from '../push/push-store.js';
import { AppError } from '../../common/errors/app-error.js';
import { setCookie } from '../../common/http/cookies.js';
import { clientIp } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';
import { PHONE_COOKIE } from './phone-shell.js';

/** Failed or successful pairing attempts allowed on one share listener in the window. */
export const PAIR_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };
/** Browsers keep a cookie at most 400 days; the office ends an unused phone after 30 days by itself. */
const PHONE_COOKIE_DAYS = 400;

@Controller('api')
export class ShareController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  private localOnly(): void {
    if (this.options.mode !== 'local') throw new AppError(409, 'local_mode_only', 'opening the office on a phone is for the local office; a server is reached at its own address');
  }

  @Get('share')
  status(): unknown {
    this.localOnly();
    const s = readShareState(this.home);
    return {
      sharing: s !== null,
      kept: shareKeep(this.home) !== null,
      ...(s
        ? {
            port: s.port,
            started_at: s.started_at,
            fingerprint: s.fingerprint,
            addresses: s.addresses.map((a) => ({ ...a, url: `https://${a.host}:${s.port}/` })),
            ...(s.moved_from?.length ? { moved_from: s.moved_from } : {}),
          }
        : { addresses: [] }),
      phones: listPhones(this.home).map((p) => ({ ...p, notifications: subscriptionsOf(phoneHolder(p.id), this.home).length > 0 })),
    };
  }

  @Post('share/pairing-code')
  @HttpCode(201)
  pairingCode(): unknown {
    this.localOnly();
    const s = readShareState(this.home);
    if (!s) throw new AppError(409, 'share_not_running', 'not sharing: run "deir share" in a terminal first');
    const { code, expires_at } = createPairingCode(this.home);
    // Tailscale first: it has a certificate every phone trusts (the one to use on an iPhone).
    const ordered = [...s.addresses].sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'tailscale' ? -1 : 1));
    const links = ordered.map((a) => {
      const url = pairingUrl(a, s.port, code);
      return { kind: a.kind, host: a.host, url, qr: qrRows(encodeQr(url)) };
    });
    return { expires_at, links };
  }

  @Post('share/stop')
  stop(): unknown {
    this.localOnly();
    const s = readShareState(this.home);
    // The running share watches its state file and stops when it is gone; the office stops keeping it.
    setShareKeep(null, this.home);
    clearShareState(this.home);
    return { stopped: s !== null };
  }

  @Delete('share/phones/:id')
  @HttpCode(204)
  revoke(@Param('id') id: string): void {
    this.localOnly();
    if (!revokePhone(id, this.home)) throw new AppError(404, 'phone_not_found', `no paired phone ${id}`);
    dropPhoneSubscriptions(livePhones(this.home), this.home);
  }

  @Post('share/phones/:id/test')
  @HttpCode(200)
  async testPhone(@Param('id') id: string): Promise<unknown> {
    this.localOnly();
    if (!livePhones(this.home).includes(id)) throw new AppError(404, 'phone_not_found', `no paired phone ${id}`);
    if (!subscriptionsOf(phoneHolder(id), this.home).length) throw new AppError(409, 'push_not_subscribed', 'notifications are not on for that phone: turn them on in Settings on the phone');
    return deliver(phoneHolder(id), testPayload, this.home, this.options.pushFetch);
  }

  @Post('share/pair')
  @HttpCode(201)
  pair(@Req() req: IncomingMessage, @Res({ passthrough: true }) res: ServerResponse, @Body() raw: unknown): unknown {
    const share = this.options.share;
    if (!share) throw new AppError(409, 'share_listener_only', 'a phone pairs on the address "deir share" shows, not here');
    const wait = hitRateLimit('share:pair', PAIR_LIMIT.max, PAIR_LIMIT.windowMs, this.home);
    if (wait) throw new AppError(429, 'rate_limited', `too many pairing attempts; try again in ${wait} seconds`, { retry_after: wait });
    const body = asRecord(raw);
    const code = typeof body.code === 'string' ? body.code.slice(0, 64) : '';
    const name = typeof body.name === 'string' ? body.name.slice(0, 200) : '';
    const ip = clientIp(req, false);
    try {
      const { phone, token } = redeemPairingCode(code, name || phoneName(String(req.headers['user-agent'] ?? '')), ip, this.home);
      setCookie(res, PHONE_COOKIE, token, { maxAge: PHONE_COOKIE_DAYS * 86400, secure: true });
      share.onPair?.({ id: phone.id, name: phone.name, ip });
      return { phone: { id: phone.id, name: phone.name } };
    } catch (e) {
      if (e instanceof PairingCodeInvalidError) throw new AppError(400, 'pairing_code_invalid', e.message);
      if (e instanceof TooManyPhonesError) throw new AppError(409, 'too_many_phones', e.message);
      throw e;
    }
  }
}

/** A plain name for a phone from its browser's user agent ("iPhone", "Android phone"). */
export function phoneName(ua: string): string {
  if (/iPad/i.test(ua)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return 'Android phone';
  return 'Phone';
}
