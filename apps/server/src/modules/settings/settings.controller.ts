// Settings and the local profile: how the agents talk (language, persona), this machine's session rules,
// the owner's name, the runtimes and skill sources, the organization templates, and who is signed in.
import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import {
  allAgents, asRecord, AVATAR_COLORS, cleanName, gitUserName, isAvatarColor, listCompanies, loadCompany, orgOf, osDisplayName, ownerName,
  readPreferences, resolveAll, RUNTIMES, templateSummaries, writePreferences, can, hasUsers, type AvatarColor, type Principal,
} from '@deir/core';
import { allContexts, canCtx, projectLabel } from '../../common/access.js';
import { HttpError } from '../../common/errors/http-error.js';
import { User, type DeirRequest } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';

@Controller('api')
export class SettingsController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  @Get('auth/status')
  status(): { mode: string; needsSetup: boolean } {
    return { mode: this.options.mode, needsSetup: this.options.mode === 'server' && !hasUsers(this.home) };
  }

  @Get('auth/me')
  me(@User() user: Principal, @Req() req: DeirRequest): { mode: string; user: Principal; phone: boolean } {
    return { mode: this.options.mode, user, phone: req.phone !== undefined };
  }

  // How the agents talk to the human on this machine (language, persona). Changing it: the workspace owner.
  @Get('preferences')
  preferences(): unknown {
    return readPreferences(this.home);
  }

  @Post('preferences')
  @HttpCode(200)
  setPreferences(@User() user: Principal, @Body() raw: unknown): unknown {
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner changes how the agents talk');
    const body = asRecord(raw);
    const patch: { language?: 'en' | 'ar'; persona?: boolean; name?: string; name_asked?: boolean; avatar_color?: AvatarColor } = {};
    if (body.language !== undefined) {
      if (body.language !== 'en' && body.language !== 'ar') throw new HttpError(400, 'language must be en or ar');
      patch.language = body.language;
    }
    if (body.persona !== undefined) {
      if (typeof body.persona !== 'boolean') throw new HttpError(400, 'persona must be true or false');
      patch.persona = body.persona;
    }
    // Profile (local mode): the name to be called by and the avatar color.
    if (body.name !== undefined) {
      if (typeof body.name !== 'string') throw new HttpError(400, 'name must be text');
      if (this.options.mode !== 'local') throw new HttpError(400, 'in server mode the name is part of your account');
      patch.name = cleanName(body.name);
      patch.name_asked = true;
    }
    if (body.avatar_color !== undefined) {
      if (!isAvatarColor(body.avatar_color)) throw new HttpError(400, `avatar_color must be one of ${AVATAR_COLORS.join(', ')}`);
      patch.avatar_color = body.avatar_color;
    }
    // This machine's session rules: cleanup after merge, the connector.
    const sessions: Record<string, unknown> = {};
    const sb = asRecord(body.sessions);
    if (sb.cleanup !== undefined) {
      if (sb.cleanup !== 'button' && sb.cleanup !== 'auto') throw new HttpError(400, 'cleanup must be button or auto');
      sessions.cleanup = sb.cleanup;
    }
    if (sb.connector !== undefined) {
      if (typeof sb.connector !== 'boolean') throw new HttpError(400, 'connector must be true or false');
      sessions.connector = sb.connector;
    }
    return writePreferences(this.home, { ...patch, ...(Object.keys(sessions).length ? { sessions } : {}) });
  }

  // The dashboard's language switch: the language only, nothing else, so a paired phone may use it too.
  @Post('preferences/language')
  @HttpCode(200)
  setLanguage(@User() user: Principal, @Body() raw: unknown): { language: 'en' | 'ar' } {
    if (!user.workspaceOwner) throw new HttpError(403, 'not allowed: only the workspace owner changes how the agents talk');
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const extra = body ? Object.keys(body).filter((k) => k !== 'language') : [];
    if (!body || extra.length) throw new HttpError(400, `only language can be set here${extra.length ? `, not ${extra.join(', ')}` : ''}`);
    if (body.language !== 'en' && body.language !== 'ar') throw new HttpError(400, 'language must be en or ar');
    return { language: writePreferences(this.home, { language: body.language }).language };
  }

  // The local owner's name: asked once at install or on the first visit, editable in Profile. Left empty,
  // git's user.name is used, then the OS account's display name, and only then a generic "Boss".
  @Get('profile/name')
  profileName(): Record<string, unknown> {
    const p = readPreferences(this.home);
    const shown = ownerName(this.home);
    const git = gitUserName();
    const fallback = git || osDisplayName();
    return {
      name: p.name,
      asked: p.name_asked,
      suggestion: p.name || fallback,
      shown: shown.name,
      source: shown.source,
      fallback,
      fallback_source: git ? 'git' : fallback ? 'os' : 'none',
    };
  }

  @Post('profile/name')
  @HttpCode(200)
  setProfileName(@Body() raw: unknown): { name: string; asked: true } {
    if (this.options.mode !== 'local') throw new HttpError(400, 'in server mode the name is part of your account (Profile)');
    const body = asRecord(raw);
    if (body.name !== undefined && typeof body.name !== 'string') throw new HttpError(400, 'name must be text');
    const p = writePreferences(this.home, { name: cleanName(body.name), name_asked: true });
    return { name: p.name, asked: true };
  }

  @Get('templates')
  templates(): unknown {
    return { templates: templateSummaries(), default: 'software-company' };
  }

  // Settings: the mode, the runtimes the agents run in, and where skills come from.
  @Get('settings')
  settings(@User() user: Principal): unknown {
    const runtimes = this.runtimes(user);
    const sources = new Map<string, { source: string; skills: Set<string>; projects: Set<string>; pinned: number; unpinned: number }>();
    for (const ctx of allContexts(this.home, this.options.mode === 'server').filter((x) => canCtx(user, 'read', x))) {
      for (const r of resolveAll(ctx.project, ctx.company, this.home)) {
        for (const m of r.binding.skills) {
          const key = m.source ?? '(no source)';
          const s = sources.get(key) ?? { source: key, skills: new Set(), projects: new Set(), pinned: 0, unpinned: 0 };
          s.skills.add(m.skill);
          s.projects.add(projectLabel(orgOf(ctx.company), ctx.project.id));
          if (m.ref && m.ref !== 'to-pin') s.pinned++;
          else s.unpinned++;
          sources.set(key, s);
        }
      }
    }
    return {
      mode: this.options.mode,
      user: { id: user.id, name: user.name, workspaceOwner: user.workspaceOwner },
      runtimes,
      sources: [...sources.values()].map((s) => ({ source: s.source, skills: [...s.skills].sort(), projects: [...s.projects].sort(), pinned: s.pinned, unpinned: s.unpinned })),
    };
  }

  // The runtimes alone (Settings, Profile), without the session rules, skill sources or templates.
  @Get('settings/runtimes')
  runtimesView(@User() user: Principal): unknown {
    return { mode: this.options.mode, runtimes: this.runtimes(user) };
  }

  /** Each runtime with the enabled agents on it, in the organizations this person may read. */
  private runtimes(user: Principal): { id: string; agents: { org: string; org_name: string; role: string; name: string }[] }[] {
    const orgIds = listCompanies(this.home).filter((id) => can(user, 'read', id));
    return RUNTIMES.map((id) => ({
      id,
      agents: orgIds.flatMap((org) => {
        const co = loadCompany(org, this.home);
        return allAgents(co).filter((a) => a.enabled && a.runtime === id).map((a) => ({ org, org_name: co.name, role: a.role, name: a.name }));
      }),
    }));
  }
}
