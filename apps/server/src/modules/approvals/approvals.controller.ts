// Approvals and notices: every approval the person can read (with whether they may decide it), deciding one
// from the dashboard, and the inbox notices about the heavy lock (a session's turn came, a stopped session's
// lock was freed).
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { asRecord, asString, decide, eventStore, heavyKind, listApprovals, sessionNames, listFeatures, loadFeature, orgOf, type Principal } from '@deir/core';
import { allContexts, canCtx, findApproval, needProject } from '../../common/access.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api')
export class ApprovalsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  @Get('approvals')
  list(@User() user: Principal, @Query('status') status?: string): unknown {
    return allContexts(this.options.home)
      .filter((ctx) => canCtx(user, 'read', ctx))
      .flatMap((ctx) =>
        listApprovals(ctx.project.root)
          .filter((a) => !status || a.status === status)
          .map((a) => ({
            ...a,
            company: orgOf(ctx.company),
            org_name: ctx.company.standalone ? null : ctx.company.name,
            project: ctx.project.id,
            feature_title: a.feature && listFeatures(ctx.project.root).includes(a.feature) ? loadFeature(ctx.project.root, a.feature).title : null,
            canDecide: canCtx(user, 'decide_approval', ctx),
          })),
      );
  }

  // Notices for the inbox: a session's turn came and it took the heavy lock by itself, or a stopped session's
  // lock was freed. Information only (nothing to decide), from the last two days of every readable project.
  @Get('notices')
  notices(@User() user: Principal): unknown {
    const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
    return allContexts(this.options.home)
      .filter((ctx) => canCtx(user, 'read', ctx))
      .flatMap((ctx) => {
        const names = sessionNames(ctx.project.root);
        return eventStore(ctx.project.root)
          .list()
          .filter((e) => e.at >= since && ((e.type === 'heavy.taken' && asRecord(e.data).waited_since) || (e.type === 'heavy.released' && asRecord(e.data).auto)))
          .map((e) => {
            const d = asRecord(e.data);
            return {
              id: `${ctx.project.id}:${e.at}:${e.type}`,
              at: e.at,
              kind: e.type === 'heavy.taken' ? 'heavy.turn' : 'heavy.freed',
              company: orgOf(ctx.company),
              project: ctx.project.id,
              project_name: ctx.project.name,
              label: asString(d.label),
              session_name: (e.session && names.get(e.session)) || null,
              command: asString(d.command),
              what: e.type === 'heavy.taken' ? asString(d.kind) || heavyKind(asString(d.command)) : null,
              waited_since: asString(d.waited_since) || null,
              reason: asString(d.reason) || null,
              feature: e.feature ?? null,
            };
          });
      })
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 50);
  }

  @Post('approvals/:id/decide')
  @HttpCode(200)
  decide(@User() user: Principal, @Param('id') id: string, @Body() raw: unknown): unknown {
    const body = asRecord(raw);
    const said = asString(body.decision).toLowerCase();
    const decision = said === 'approve' || said === 'approved' ? 'approved' : said === 'reject' || said === 'rejected' ? 'rejected' : null;
    if (!decision) throw new HttpError(400, 'decision must be "approve" or "reject"');
    const { ctx, approval } = findApproval(this.options.home, id);
    if (!canCtx(user, 'read', ctx)) throw new HttpError(404, `no approval ${approval.id}`);
    needProject(user, 'decide_approval', orgOf(ctx.company), ctx.project.id);
    if (approval.status !== 'pending') throw new HttpError(409, `approval ${approval.id} is already ${approval.status}`);
    return decide(ctx, approval.id, decision, 'dashboard', asString(body.note), user.id);
  }
}
