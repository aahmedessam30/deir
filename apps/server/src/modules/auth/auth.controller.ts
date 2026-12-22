// Signing in, server mode only (local mode has no accounts: the token is the pass). Setup makes the first
// account (the workspace owner) with the one-time setup token; after that the only way in is an invite link
// (join), there is no open sign-up. Login and logout; a forgotten password and its reset link. Failed attempts are rate-limited per address. Every route here is public (no session
// needed); the shell still checks the Origin of these writes.
import type { ServerResponse } from 'node:http';
import { Body, Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import {
  acceptInvite, asRecord, asString, authenticate, consumeResetToken, createResetToken, createSession, createUser, deleteSession, hasUsers, inviteFor,
  loadCompany, noopMailer, publicUser, SESSION_TTL_MS,
} from '@deir/core';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { deleteCookie, getCookie, setCookie } from '../../common/http/cookies.js';
import { clientIp, isHttps, ownOrigin, type DeirRequest } from '../../common/http/request.js';
import { SESSION_COOKIE, tokenMatches } from '../../common/http/shell.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';
import { AuthState } from './auth-state.js';

@Controller('api/auth')
export class AuthController {
  constructor(
    @Inject(SERVER_OPTIONS) private readonly options: ServerOptions,
    @Inject(AuthState) private readonly state: AuthState,
  ) {}

  private get home(): string {
    return this.options.home;
  }

  /** Local mode has no such routes. */
  private serverOnly(): void {
    if (this.options.mode !== 'server') throw new HttpError(404, 'not found');
  }

  private startSession(req: DeirRequest, res: ServerResponse, userId: string): void {
    const ua = req.headers['user-agent'];
    const { token } = createSession(userId, this.home, SESSION_TTL_MS, { userAgent: (Array.isArray(ua) ? ua[0] : ua) ?? '', ip: clientIp(req, this.options.trustProxy) });
    setCookie(res, SESSION_COOKIE, token, { maxAge: Math.floor(SESSION_TTL_MS / 1000), secure: isHttps(req, this.options.trustProxy) });
  }

  // Setup works only while no account exists, and only with the one-time token printed at start.
  @Post('setup')
  @HttpCode(200)
  setup(@Req() req: DeirRequest, @Res({ passthrough: true }) res: ServerResponse, @Body() raw: unknown): unknown {
    this.serverOnly();
    if (hasUsers(this.home)) throw new HttpError(409, 'setup is closed: an owner account already exists', undefined, undefined, 'setup_closed');
    const body = asRecord(raw);
    if (!this.state.setupToken || !tokenMatches(asString(body.token), this.state.setupToken)) throw new HttpError(403, 'missing or wrong setup token', undefined, undefined, 'setup_token_wrong');
    let user;
    try {
      user = createUser({ name: asString(body.name), email: asString(body.email), password: asString(body.password), workspaceOwner: true }, this.home);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
    this.state.setupToken = undefined;
    this.startSession(req, res, user.id);
    return { user: publicUser(user), workspaceOwner: true };
  }

  @Post('login')
  @HttpCode(200)
  login(@Req() req: DeirRequest, @Res({ passthrough: true }) res: ServerResponse, @Body() raw: unknown): unknown {
    this.serverOnly();
    const body = asRecord(raw);
    const email = asString(body.email).trim().toLowerCase();
    const ip = clientIp(req, this.options.trustProxy);
    const wait = this.state.limiter.blockedFor(ip, email);
    if (wait) throw new HttpError(429, `too many failed logins; try again in ${wait} seconds`, wait);
    const user = authenticate(email, asString(body.password), this.home);
    if (!user) {
      this.state.limiter.fail(ip, email);
      throw new HttpError(401, 'wrong email or password', undefined, undefined, 'wrong_credentials');
    }
    this.state.limiter.succeed(ip, email);
    this.startSession(req, res, user.id);
    return { user: publicUser(user) };
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Req() req: DeirRequest, @Res({ passthrough: true }) res: ServerResponse): unknown {
    this.serverOnly();
    deleteSession(getCookie(req, SESSION_COOKIE) ?? '', this.home);
    deleteCookie(res, SESSION_COOKIE, { secure: isHttps(req, this.options.trustProxy) });
    return { ok: true };
  }

  // Forgot password: the same answer whether or not the account exists. With no mailer, the workspace owner
  // makes a link with "deir user reset-link <email>".
  @Post('forgot')
  @HttpCode(202)
  async forgot(@Req() req: DeirRequest, @Body() raw: unknown): Promise<unknown> {
    this.serverOnly();
    const mailer = this.options.mailer ?? noopMailer;
    const email = asString(asRecord(raw).email).trim().toLowerCase();
    const ip = clientIp(req, this.options.trustProxy);
    const wait = this.state.limiter.blockedFor(ip, `forgot|${email}`);
    if (wait) throw new HttpError(429, `too many requests; try again in ${wait} seconds`, wait);
    this.state.limiter.fail(ip, `forgot|${email}`);
    if (mailer.delivers && email) {
      const reset = createResetToken(email, this.home);
      if (reset) await mailer.sendPasswordReset({ email: reset.user.email, name: reset.user.name }, `${ownOrigin(req, this.options.trustProxy)}/reset?token=${reset.token}`, reset.expiresAt);
    }
    return {
      ok: true,
      message: mailer.delivers
        ? 'If an account has this email, a reset link is on its way. It works once, for 30 minutes.'
        : 'Email is not set up on this office. Ask the workspace owner to run "deir user reset-link <your email>" and send you the link.',
    };
  }

  // Reset password with a single-use token (30 minutes). Ends every session of the account.
  @Post('reset')
  @HttpCode(200)
  reset(@Req() req: DeirRequest, @Body() raw: unknown): unknown {
    this.serverOnly();
    const body = asRecord(raw);
    const ip = clientIp(req, this.options.trustProxy);
    const wait = this.state.limiter.blockedFor(ip, 'reset');
    if (wait) throw new HttpError(429, `too many attempts; try again in ${wait} seconds`, wait);
    try {
      const user = consumeResetToken(asString(body.token), asString(body.password), this.home);
      this.state.limiter.succeed(ip, 'reset');
      return { ok: true, email: user.email };
    } catch (e) {
      this.state.limiter.fail(ip, 'reset');
      throw new HttpError(400, messageOf(e));
    }
  }

  // What an invite link is for: the join page shows the email, organization and role before the form.
  @Post('invite')
  @HttpCode(200)
  invite(@Req() req: DeirRequest, @Body() raw: unknown): unknown {
    this.serverOnly();
    const ip = clientIp(req, this.options.trustProxy);
    const wait = this.state.limiter.blockedFor(ip, 'invite');
    if (wait) throw new HttpError(429, `too many attempts; try again in ${wait} seconds`, wait);
    const inv = inviteFor(asString(asRecord(raw).token), this.home);
    if (!inv) {
      this.state.limiter.fail(ip, 'invite');
      throw new HttpError(400, 'this invite link is not valid or has expired; ask for a new one', undefined, undefined, 'invite_invalid');
    }
    let orgName = inv.orgId;
    try {
      orgName = loadCompany(inv.orgId, this.home).name || inv.orgId;
    } catch {
      // the organization is gone; the id still says which it was
    }
    return { email: inv.email, org: inv.orgId, orgName, role: inv.role, expiresAt: inv.expiresAt };
  }

  // Join with an invite: makes the account with the invited email and role, spends the invite, signs in.
  @Post('join')
  @HttpCode(200)
  join(@Req() req: DeirRequest, @Res({ passthrough: true }) res: ServerResponse, @Body() raw: unknown): unknown {
    this.serverOnly();
    const body = asRecord(raw);
    const ip = clientIp(req, this.options.trustProxy);
    const wait = this.state.limiter.blockedFor(ip, 'invite');
    if (wait) throw new HttpError(429, `too many attempts; try again in ${wait} seconds`, wait);
    if (!inviteFor(asString(body.token), this.home)) {
      this.state.limiter.fail(ip, 'invite');
      throw new HttpError(400, 'this invite link is not valid or has expired; ask for a new one', undefined, undefined, 'invite_invalid');
    }
    let joined;
    try {
      joined = acceptInvite(asString(body.token), { name: asString(body.name), password: asString(body.password) }, this.home);
    } catch (e) {
      throw new HttpError(400, messageOf(e));
    }
    this.startSession(req, res, joined.user.id);
    return { user: publicUser(joined.user), org: joined.membership.orgId, role: joined.membership.role };
  }
}
