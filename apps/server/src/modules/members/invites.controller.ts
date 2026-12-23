// Invites, server mode only: once the owner account exists, people join an organization by an invite link
// (single use, 7 days) made by an owner or an admin (admins never invite an owner). There is no email yet:
// the link is shown to copy and send by any channel. The workspace owner also makes reset links for people
// here (Team, person, Reset link), as "deir user reset-link" does at a terminal.
import type { IncomingMessage } from 'node:http';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import {
  AccountExistsError, asRecord, asString, companyExists, createInvite, createResetToken, getUser, inviteRoles, isRole, ROLES, listInvites, revokeInvite,
  type Principal,
} from '@deir/core';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { ownOrigin, User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api')
export class InvitesController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  private serverOnly(): void {
    if (this.options.mode !== 'server') throw new HttpError(409, 'local mode has no accounts; invites exist in server mode', undefined, undefined, 'local_mode');
  }

  /** The roles this person may invite to `org` with, or 403 when none. */
  private roles(user: Principal, org: string) {
    const roles = inviteRoles(user, org);
    if (!roles.length) throw new HttpError(403, `not allowed: invite members in ${org}`);
    if (!companyExists(org, this.home)) throw new HttpError(404, `no company ${org}`);
    return roles;
  }

  private link(req: IncomingMessage, page: 'join' | 'reset', token: string): string {
    return `${ownOrigin(req, this.options.trustProxy)}/${page}?token=${token}`;
  }

  @Get('companies/:org/invites')
  list(@User() user: Principal, @Param('org') org: string): unknown {
    this.serverOnly();
    const roles = this.roles(user, org);
    return { org, roles, invites: listInvites(org, this.home) };
  }

  @Post('companies/:org/invites')
  @HttpCode(201)
  create(@User() user: Principal, @Req() req: IncomingMessage, @Param('org') org: string, @Body() raw: unknown): unknown {
    this.serverOnly();
    const roles = this.roles(user, org);
    const body = asRecord(raw);
    const role = asString(body.role, 'member');
    if (!isRole(role)) throw new HttpError(400, `role must be one of ${ROLES.join(', ')}`);
    if (!roles.includes(role)) throw new HttpError(403, `not allowed: invite an ${role} to ${org}`);
    try {
      const { token, invite } = createInvite({ email: asString(body.email), orgId: org, role, by: user.id }, this.home);
      return { invite, link: this.link(req, 'join', token) };
    } catch (e) {
      if (e instanceof AccountExistsError) throw new HttpError(409, messageOf(e), undefined, undefined, 'account_exists');
      throw new HttpError(400, messageOf(e));
    }
  }

  @Delete('companies/:org/invites/:id')
  @HttpCode(200)
  revoke(@User() user: Principal, @Param('org') org: string, @Param('id') id: string): unknown {
    this.serverOnly();
    const roles = this.roles(user, org);
    const invite = listInvites(org, this.home).find((i) => i.id === id);
    if (!invite) throw new HttpError(404, `no open invite ${id} in ${org}`);
    if (!roles.includes(invite.role)) throw new HttpError(403, `not allowed: withdraw an invite as ${invite.role}`);
    revokeInvite(org, id, this.home);
    return { ok: true };
  }

  // A one-time reset link (30 minutes) for someone's account: the workspace owner only, as with
  // "deir user reset-link". A new link voids the older one.
  @Post('users/:userId/reset-link')
  @HttpCode(200)
  resetLink(@User() user: Principal, @Req() req: IncomingMessage, @Param('userId') userId: string): unknown {
    this.serverOnly();
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner makes reset links');
    const account = getUser(userId, this.home);
    if (!account) throw new HttpError(404, `no account ${userId}`);
    const reset = createResetToken(account.email, this.home);
    if (!reset) throw new HttpError(404, `no account ${userId}`);
    return { email: account.email, link: this.link(req, 'reset', reset.token), expiresAt: reset.expiresAt };
  }
}
