// The Office screen and the sessions board.
//
// GET /api/office?org=<id>&project=<id>: what the Office screen needs for one project in one call. The
// roster by department (the departments actually present, agents with a status derived from the recent
// events), the pending approvals (who waits at your desk), and the latest events for the feed.
//   org: an organization id; empty, "none" or left out for a standalone project.
// Read permission on the project is required, as for the project routes (organization or project role).
//
// For one project (both scopes): the sessions board, cleaning up a finished session, and releasing a stuck
// heavy lock.
import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  buildSessionBoard, canDecideOn, canProject, departmentView, nameUnnamedSessions, cleanupFeatureSession, eventStore, findProjectEntry, listApprovals, loadCompany, loadContext, loadScope,
  releaseHeavyLock, settleSessionBoard, type AgentDef, type Company, type DeirEvent, type Principal,
} from '@deir/core';
import { needProject, projectContext } from '../../common/access.js';
import { syncedApprovals, syncedBoard, syncedEvents, syncedSource, syncKey } from '../../common/synced.js';
import { hasCopy, isSynced } from '../../common/views.js';
import { HttpError, messageOf } from '../../common/errors/http-error.js';
import { User } from '../../common/http/request.js';
import { SERVER_OPTIONS, type ServerOptions } from '../../server-options.js';
import { OFFICE_RECENT, officeStatuses, subagentBusyRoles } from './office-status.js';

const ORG = 'companies/:org/projects/:project';
const ONE = 'projects/:project';

/** A role's line on hover: "Backend builder", "Code reviewer on Codex", "Marketer, per release". */
function roleLine(a: AgentDef): string {
  const words = a.role.replace(/[-_]+/g, ' ');
  const base = words ? words[0]!.toUpperCase() + words.slice(1) : a.role;
  return `${base}${a.runtime === 'codex' ? ' on Codex' : ''}${a.perRelease ? ', per release' : ''}`;
}

@Controller('api')
export class OfficeController {
  constructor(@Inject(SERVER_OPTIONS) private readonly options: ServerOptions) {}

  private get home(): string {
    return this.options.home;
  }

  private get server(): boolean {
    return this.options.mode === 'server';
  }

  @Get('office')
  office(@User() user: Principal, @Query('org') rawOrg?: string, @Query('project') rawProject?: string): unknown {
    const home = this.home;
    const trimmed = (rawOrg ?? '').trim();
    const org = trimmed === '' || trimmed === 'none' ? null : trimmed;
    const project = (rawProject ?? '').trim();
    if (!project) throw new HttpError(400, 'project is required (?project=<id>, and ?org=<id> for a project of an organization)');
    const label = org ? `${org}/${project}` : `${project} (standalone)`;
    if (!canProject(user, 'read', org, project)) throw new HttpError(403, `not allowed: read on ${label}`);
    const entry = findProjectEntry(org, project, home);
    if (!entry) throw new HttpError(404, `no project ${label}`);

    let company: Company;
    let events: DeirEvent[] = [];
    let approvals: ReturnType<typeof listApprovals> = [];
    let busy = new Set<string>();
    const cloned = hasCopy(entry);
    // On a server, a synced project shows what the linked laptops sent, whether or not there is a clone here.
    const synced = isSynced(home, org, entry, this.server);
    if (synced) {
      const key = syncKey(org, project);
      company = org ? loadCompany(org, home) : loadScope(null, home, entry.name);
      events = syncedEvents(home, key);
      approvals = syncedApprovals(home, key, 'pending');
      busy = subagentBusyRoles(events);
    } else if (cloned) {
      const ctx = loadContext(entry.local_path!, home);
      company = ctx.company;
      events = eventStore(ctx.project.root).list();
      approvals = listApprovals(ctx.project.root, { status: 'pending' });
      // A running sub-agent keeps its role busy; the web lights each session's main role from the sessions board.
      busy = subagentBusyRoles(events);
    } else {
      // Not on this machine yet: the roster of its organization (or of the workspace), nobody busy.
      company = org ? loadCompany(org, home) : loadScope(null, home, entry.name);
    }
    const waiting = new Set(approvals.map((a) => a.requested_by));
    const all = company.departments.flatMap((d) => d.agents);
    const statuses = officeStatuses(all, events, waiting, Date.now(), busy);
    return {
      org,
      project: { id: entry.id, name: entry.name ?? entry.id },
      company: company.standalone ? null : { id: company.id, name: company.name },
      cloned,
      synced: synced ? syncedSource(home, syncKey(org, project), hasCopy(entry)) : null,
      can_staff: cloned && !synced && canProject(user, 'manage_org', org, project),
      departments: company.departments
        .filter((d) => d.agents.length || d.custom)
        .map((d) => ({
          ...departmentView(d),
          agents: d.agents.map((a) => ({
            id: a.role,
            role: roleLine(a),
            name: a.name,
            runtime: a.runtime,
            enabled: a.enabled,
            perRelease: a.perRelease,
            ...(statuses.get(a.role) ?? { status: 'idle' as const, since: null }),
          })),
        })),
      approvals: approvals.map((a) => ({
        id: a.id,
        kind: a.kind,
        title: a.title,
        feature: a.feature ?? null,
        requested_by: a.requested_by,
        requested_at: a.requested_at,
        canDecide: canDecideOn(user, a.kind, org, project),
      })),
      recent: events.slice(-OFFICE_RECENT).reverse(),
    };
  }

  // The sessions board: every Claude Code session of the project (status, PR, preview, cost, time, the agents
  // in it), the heavy lock (holder and waiters) and this machine's memory. Merged PRs end their sessions here
  // and, when cleanup is automatic, the clean worktrees of merged features are taken away.
  @Get(`${ORG}/sessions`)
  orgSessions(@User() user: Principal, @Param('org') org: string, @Param('project') project: string): unknown {
    return this.sessions(user, org, project);
  }
  @Get(`${ONE}/sessions`)
  oneSessions(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string): unknown {
    return this.sessions(user, org || null, project);
  }

  @Post(`${ORG}/sessions/:feature/cleanup`)
  @HttpCode(200)
  orgCleanup(@User() user: Principal, @Param('org') org: string, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.cleanup(user, org, project, feature);
  }
  @Post(`${ONE}/sessions/:feature/cleanup`)
  @HttpCode(200)
  oneCleanup(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string, @Param('feature') feature: string): unknown {
    return this.cleanup(user, org || null, project, feature);
  }

  @Post(`${ORG}/heavy/release`)
  @HttpCode(200)
  orgRelease(@User() user: Principal, @Param('org') org: string, @Param('project') project: string): unknown {
    return this.release(user, org, project);
  }
  @Post(`${ONE}/heavy/release`)
  @HttpCode(200)
  oneRelease(@User() user: Principal, @Query('org') org: string | undefined, @Param('project') project: string): unknown {
    return this.release(user, org || null, project);
  }

  private sessions(user: Principal, org: string | null, project: string): unknown {
    needProject(user, 'read', org, project);
    const entry = findProjectEntry(org, project, this.home);
    // A synced project: its board from the laptops' sessions and locks, read only (cleanup and releasing stay there).
    if (entry && isSynced(this.home, org, entry, this.server)) return syncedBoard(this.home, org, project, hasCopy(entry));
    const ctx = projectContext(this.home, org, project, this.server);
    const built = buildSessionBoard(ctx.project, { home: this.home });
    // Read-only roles (viewer, billing) look at the board without writing to it.
    const viewer = !canProject(user, 'edit_project', org, project);
    // A session whose hooks never recorded a name gets the title Claude Code keeps for it, when it has one.
    const board = { ...built, cards: nameUnnamedSessions(ctx.project.root, built.cards, { record: !viewer }) };
    const cleaned = viewer ? [] : settleSessionBoard(ctx.project.root, board);
    // The buttons match the routes: cleaning up and freeing the lock need manage_org on the project; the
    // session settings are the workspace owner's preferences.
    return { ...board, cleaned, canManage: canProject(user, 'manage_org', org, project), canChangeSettings: user.workspaceOwner };
  }

  // Clean up a finished session: its worktree goes (git keeps one with changes), the branch stays.
  private cleanup(user: Principal, org: string | null, project: string, feature: string): unknown {
    needProject(user, 'manage_org', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    try {
      return cleanupFeatureSession(ctx.project.root, feature);
    } catch (e) {
      throw new HttpError(409, messageOf(e));
    }
  }

  // Release the heavy lock by hand (a dead holder frees itself after two minutes; this is for a stuck one).
  private release(user: Principal, org: string | null, project: string): unknown {
    needProject(user, 'manage_org', org, project);
    const ctx = projectContext(this.home, org, project, this.server);
    const was = releaseHeavyLock(ctx.project.root, { force: true, by: `human:dashboard:${user.id}` });
    return { ok: true, released: was ? { label: was.label, command: was.command, since: was.since } : null };
  }
}
