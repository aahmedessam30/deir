// Server mode: linked laptops. A signed-in person makes a one-time link code; the laptop
// trades it for a device token (POST devices/link, the code is the credential, rate-limited per address in
// SQLite). With the token the laptop rotates it, unlinks itself, says it is online (heartbeat, no body: the
// shell's token check records when and from where) and asks which projects it may sync; the shell
// lets the token reach those routes only. The Devices list: your own devices; an owner or admin of an
// organization also sees its members' devices and may revoke them.
import type { IncomingMessage } from 'node:http';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import {
  allScopes, asRecord, canProject, createLinkCode, deviceFor, hitRateLimit, LinkCodeInvalidError, listDevicesFor, listProjects, redeemLinkCode,
  revokeDevice, roleInProject, rotateDeviceToken, SYNC_EXTRAS, TooManyLinkCodesError, type Principal,
} from '@deir/core';
import { AppError } from '../../common/errors/app-error.js';
import { HttpError } from '../../common/errors/http-error.js';
import { clientIp, Device, User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** Link code checks allowed per address in the window. */
export const LINK_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };
/** Heartbeats allowed per device in the window (the laptop sends one a minute). */
export const HEARTBEAT_LIMIT = { max: 10, windowMs: 60_000 };

type LinkedDevice = { id: string; user_id: string; name: string };

const text = (v: unknown, field: string, max: number): string => {
  if (v === undefined) return '';
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, `${field} must be text of at most ${max} characters`);
  return v;
};

@Controller('api')
export class DevicesController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  private serverOnly(): void {
    if (this.options.mode !== 'server') throw new HttpError(409, 'local mode links to a server; devices are listed on the server', undefined, undefined, 'server_mode_only');
  }

  @Post('devices/link-codes')
  @HttpCode(201)
  linkCode(@User() user: Principal): unknown {
    this.serverOnly();
    try {
      return createLinkCode(user.id, this.home);
    } catch (e) {
      if (e instanceof TooManyLinkCodesError) throw new AppError(429, 'too_many_link_codes', e.message);
      throw e;
    }
  }

  @Get('devices')
  list(@User() user: Principal): unknown {
    this.serverOnly();
    return { devices: listDevicesFor(user, this.home) };
  }

  @Delete('devices/:id')
  @HttpCode(204)
  revoke(@User() user: Principal, @Param('id') id: string): void {
    this.serverOnly();
    // Someone else's device that this person may not see is answered as if it did not exist.
    if (!deviceFor(user, id, this.home)) throw new AppError(404, 'device_not_found', `no device ${id}`);
    revokeDevice(id, user.id, this.home);
  }

  @Post('devices/link')
  @HttpCode(201)
  link(@Req() req: IncomingMessage, @Body() raw: unknown): unknown {
    const wait = hitRateLimit(`link:${clientIp(req, this.options.trustProxy)}`, LINK_LIMIT.max, LINK_LIMIT.windowMs, this.home);
    if (wait) throw new HttpError(429, `too many link attempts; try again in ${wait} seconds`, wait);
    const body = asRecord(raw);
    const code = text(body.code, 'code', 64);
    const meta = { device_name: text(body.device_name, 'device_name', 200), platform: text(body.platform, 'platform', 64), deir_version: text(body.deir_version, 'deir_version', 64) };
    try {
      return redeemLinkCode(code, meta, this.home);
    } catch (e) {
      if (e instanceof LinkCodeInvalidError) throw new AppError(400, 'link_code_invalid', e.message);
      throw e;
    }
  }

  @Post('devices/rotate')
  @HttpCode(200)
  rotate(@Device() device: LinkedDevice): unknown {
    return rotateDeviceToken(device.id, this.home);
  }

  @Post('devices/heartbeat')
  @HttpCode(204)
  heartbeat(@Device() device: LinkedDevice): void {
    const wait = hitRateLimit(`heartbeat:${device.id}`, HEARTBEAT_LIMIT.max, HEARTBEAT_LIMIT.windowMs, this.home);
    if (wait) throw new HttpError(429, `too many heartbeats; try again in ${wait} seconds`, wait);
  }

  @Post('devices/unlink')
  @HttpCode(204)
  unlink(@Device() device: LinkedDevice): void {
    revokeDevice(device.id, device.user_id, this.home);
  }

  // The projects this device's user may sync: those on this server where they can request approvals
  // (member or stronger), by organization and id, never by path. `accepts`: the extra payload fields this
  // server takes, so a laptop sends them only to a server that knows them.
  @Get('sync/projects')
  projects(@User() user: Principal): unknown {
    const projects = allScopes(this.home).flatMap((org) =>
      listProjects(org, this.home)
        .filter((p) => canProject(user, 'request_approval', org, p.id))
        .map((p) => ({ org, id: p.id, name: p.name, role: roleInProject(user, org, p.id) })),
    );
    return { projects, accepts: [...SYNC_EXTRAS] };
  }
}
