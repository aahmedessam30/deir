// Local mode: this laptop's link to a Deir server (Settings, Server link). Link with the server's address and a
// one-time code, see the status, unlink. The device token is never sent to the dashboard.
import { Body, Controller, Delete, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { asRecord, LinkError, linkLaptop, linkStatus, unlinkLaptop, type Principal } from '@deir/core';
import { AppError } from '../../common/errors/app-error.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api')
export class ServerLinkController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private localOwner(user: Principal): void {
    if (this.options.mode !== 'local') throw new HttpError(409, 'a Deir server is not linked to another server; laptops link to it', undefined, undefined, 'local_mode_only');
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner links this laptop');
  }

  @Get('server-link')
  status(@User() user: Principal): unknown {
    this.localOwner(user);
    return linkStatus(this.options.home);
  }

  @Post('server-link')
  @HttpCode(201)
  async link(@User() user: Principal, @Body() raw: unknown): Promise<unknown> {
    this.localOwner(user);
    const body = asRecord(raw);
    if (typeof body.server_url !== 'string' || typeof body.code !== 'string') throw new HttpError(400, 'server_url and code are required');
    if (body.device_name !== undefined && typeof body.device_name !== 'string') throw new HttpError(400, 'device_name must be text');
    try {
      return await linkLaptop({ serverUrl: body.server_url, code: body.code, home: this.options.home, ...(body.device_name ? { deviceName: body.device_name } : {}) });
    } catch (e) {
      if (e instanceof LinkError) throw new AppError(e.status, e.code, e.message);
      throw e;
    }
  }

  @Delete('server-link')
  @HttpCode(200)
  async unlink(@User() user: Principal): Promise<unknown> {
    this.localOwner(user);
    return unlinkLaptop({ home: this.options.home });
  }
}
