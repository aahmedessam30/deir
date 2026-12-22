// The signed-in person's own account: profile, password, sessions. Server mode only (local mode has no
// accounts: the person at this machine is the workspace owner).
import type { ServerResponse } from 'node:http';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, Res } from '@nestjs/common';
import {
  asRecord, asString, changePassword, deleteSessionsOf, getUser, listSessionsOf, publicUser, revokeSession, sha256, updateProfile, workspaceOwnerId,
  WrongPasswordError, type Principal,
} from '@deir/core';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { deleteCookie, getCookie } from '../../common/http/cookies.js';
import { isHttps, User, type DeirRequest } from '../../common/http/request.js';
import { SESSION_COOKIE } from '../../common/http/shell.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api/me')
export class AccountController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  /** The account and the current session's token, or 409 in local mode. */
  private account(user: Principal, req: DeirRequest): { userId: string; token: string } {
    if (this.options.mode !== 'server') throw new HttpError(409, 'local mode has no accounts; profiles, passwords and sessions exist in server mode');
    return { userId: user.id, token: getCookie(req, SESSION_COOKIE) ?? '' };
  }

  @Get('profile')
  profile(@User() user: Principal, @Req() req: DeirRequest): unknown {
    const { userId } = this.account(user, req);
    const found = getUser(userId, this.home);
    if (!found) throw new HttpError(404, 'no such account');
    return { user: publicUser(found), workspaceOwner: workspaceOwnerId(this.home) === userId };
  }

  @Patch('profile')
  updateProfile(@User() user: Principal, @Req() req: DeirRequest, @Body() raw: unknown): unknown {
    const { userId } = this.account(user, req);
    const body = asRecord(raw);
    const change: { name?: string; email?: string; avatar?: string } = {};
    for (const k of ['name', 'email', 'avatar'] as const) if (typeof body[k] === 'string') change[k] = body[k] as string;
    try {
      return { user: publicUser(updateProfile(userId, change, this.home)) };
    } catch (e) {
      const taken = e instanceof Error && /already exists/.test(e.message);
      throw new HttpError(taken ? 409 : 400, messageOf(e), undefined, undefined, taken ? 'email_taken' : undefined);
    }
  }

  @Post('password')
  @HttpCode(200)
  password(@User() user: Principal, @Req() req: DeirRequest, @Body() raw: unknown): unknown {
    const { userId, token: current } = this.account(user, req);
    const body = asRecord(raw);
    try {
      changePassword(userId, asString(body.current), asString(body.password), this.home, current);
    } catch (e) {
      const wrong = e instanceof WrongPasswordError;
      throw new HttpError(wrong ? 403 : 400, messageOf(e), undefined, undefined, wrong ? 'wrong_password' : undefined);
    }
    return { ok: true, message: 'password changed; your other sessions were ended' };
  }

  @Get('sessions')
  sessions(@User() user: Principal, @Req() req: DeirRequest): unknown {
    const { userId, token: current } = this.account(user, req);
    return { sessions: listSessionsOf(userId, this.home, current) };
  }

  @Delete('sessions/:id')
  @HttpCode(200)
  endOne(@User() user: Principal, @Req() req: DeirRequest, @Res({ passthrough: true }) res: ServerResponse, @Param('id') id: string): unknown {
    const { userId, token: current } = this.account(user, req);
    const mine = listSessionsOf(userId, this.home, current).find((x) => x.id === id);
    if (!mine || !revokeSession(userId, id, this.home)) throw new HttpError(404, `no session ${id}`);
    if (mine.current) deleteCookie(res, SESSION_COOKIE, { secure: isHttps(req, this.options.trustProxy) });
    return { ok: true, signedOut: mine.current };
  }

  @Delete('sessions')
  @HttpCode(200)
  endOthers(@User() user: Principal, @Req() req: DeirRequest): unknown {
    const { userId, token: current } = this.account(user, req);
    deleteSessionsOf(userId, this.home, sha256(current));
    return { ok: true, message: 'every other session was ended' };
  }
}
