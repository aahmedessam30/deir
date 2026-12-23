// Who may do what, and finding the project or approval a route names: the office's rules, shared by
// every module.
import {
  allProjectRoots, allScopes, can, canProject, findProjectEntry, listApprovals, listCompanies, loadContext, orgOf,
  type Action, type Approval, type Principal, type ProjectContext,
} from '@deir/core';
import { HttpError } from './errors/http-error.js';
import { hasSyncedData, syncKey } from './synced.js';

/** "org/id", or "id (standalone)" for a project with no organization. */
export function projectLabel(org: string | null, project: string): string {
  return org ? `${org}/${project}` : `${project} (standalone)`;
}

/**
 * The loaded project, or 404 (not registered) / 409 (not cloned here, or on a server: shown from what linked
 * laptops sent, so its files are changed on the laptop even when the server has a clone).
 */
export function projectContext(home: string, org: string | null, project: string, server = false): ProjectContext {
  const entry = findProjectEntry(org, project, home);
  if (!entry) throw new HttpError(404, `no project ${projectLabel(org, project)}`);
  if (!entry.cloned || !entry.local_path) throw new HttpError(409, `project ${projectLabel(org, project)} is not cloned on this machine yet`);
  if (server && hasSyncedData(home, syncKey(org, entry.id))) throw new HttpError(409, `project ${projectLabel(org, project)} is synced from linked laptops: change it on the laptop`);
  return loadContext(entry.local_path, home);
}

/**
 * Every initialized project on this machine: those of each organization and the standalone ones. On a server,
 * without those that linked laptops sent data for: that data is shown, not the server's clone.
 */
export function allContexts(home: string, server = false): ProjectContext[] {
  return allProjectRoots(home, allScopes(home, listCompanies(home)))
    .filter(({ org, entry }) => !server || !hasSyncedData(home, syncKey(org, entry.id)))
    .map(({ entry }) => loadContext(entry.local_path ?? entry.path, home));
}

/** Can the user do this on the project of a context (organization role or project role)? */
export function canCtx(user: Principal, action: Action, ctx: ProjectContext): boolean {
  return canProject(user, action, orgOf(ctx.company), ctx.project.id);
}

/** 403 unless the user can do `action` in `org`. */
export function need(user: Principal, action: Action, org: string): void {
  if (!can(user, action, org)) throw new HttpError(403, `not allowed: ${action.replace(/_/g, ' ')} in ${org}`);
}

/** 403 unless the user can do `action` on the project (org null: a standalone project). */
export function needProject(user: Principal, action: Action, org: string | null, project: string): void {
  if (!canProject(user, action, org, project)) throw new HttpError(403, `not allowed: ${action.replace(/_/g, ' ')} on ${projectLabel(org, project)}`);
}

/** The approval with this id in any project, or 404. */
export function findApproval(home: string, id: string, server = false): { ctx: ProjectContext; approval: Approval } {
  for (const ctx of allContexts(home, server)) {
    const approval = listApprovals(ctx.project.root).find((a) => a.id === id);
    if (approval) return { ctx, approval };
  }
  throw new HttpError(404, `no approval ${id}`);
}
