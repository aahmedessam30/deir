// Server mode: which linked laptops are online. A laptop counts as online when the server heard from it (its
// device token was used) within the last two minutes. The list is the devices this person may see, revoked
// ones left out; "mine" marks the person's own, which the top bar shows.
import { Controller, Get, Inject } from '@nestjs/common';
import { listDevicesFor, type Principal } from '@deir/core';
import { AppError } from '../../common/errors/app-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

/** How recently a laptop must have been heard from to count as online. */
export const ONLINE_WINDOW_MS = 2 * 60 * 1000;

/** True when a laptop last seen at `lastSeen` (ISO time, or null) counts as online at `now`. */
export function isOnline(lastSeen: string | null, now = Date.now()): boolean {
  if (!lastSeen) return false;
  const at = Date.parse(lastSeen);
  // A time slightly ahead of this clock (another machine's) still counts; one far ahead does not.
  return Number.isFinite(at) && now - at <= ONLINE_WINDOW_MS && at - now <= ONLINE_WINDOW_MS;
}

@Controller('api')
export class PresenceController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  @Get('devices/online')
  online(@User() user: Principal): unknown {
    if (this.options.mode !== 'server') throw new AppError(409, 'server_mode_only', 'local mode links to a server; devices are listed on the server');
    const now = Date.now();
    const devices = listDevicesFor(user, this.options.home)
      .filter((d) => !d.revoked_at)
      .map((d) => ({ id: d.id, name: d.name, mine: d.user.id === user.id, online: isOnline(d.last_seen_at, now), last_seen_at: d.last_seen_at }));
    return { window_seconds: ONLINE_WINDOW_MS / 1000, devices };
  }
}
