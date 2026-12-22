// deir project list | move: the projects of every scope (organizations and standalone), and moving a
// project into an organization, out of one, or between two. Moving is the human's decision: the command
// refuses agent sessions and the guard blocks it for agents.
import {
  allScopes, companyExists, deirHome, eventStore, findProjectRoot, listCompanies, listProjects, loadContext, loadProject,
  moveProject, moveProjectMembers, scopesOfProject, stackLine, type ProjectEntry,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';
import { syncProject } from '../render.js';

const USAGE =
  'usage: deir project list [--json] | move [<project>] --org <org> | --none [--from <org> | --from-none]   (move: humans at a terminal only)';

/** A project row with its organization (null for a standalone project). */
export function projectRows(home: string): (ProjectEntry & { org: string | null })[] {
  return allScopes(home, listCompanies(home)).flatMap((org) => listProjects(org, home).map((p) => ({ ...p, org })));
}

/** deir project list | move */
export function projectCommand(argv: string[]): number {
  const [sub, ...rest] = argv;
  const home = deirHome();
  if (sub === 'list' || sub === 'ls') {
    const a = parse(rest, { json: { type: 'boolean' } });
    const rows = projectRows(home);
    if (a.bool('json')) {
      outJson(rows);
      return 0;
    }
    if (!rows.length) out('no projects yet; run "deir init" in a repo, or "deir workspace import <file>"');
    for (const r of rows) {
      out(`${r.org ? `${r.org}/` : '(standalone) '}${r.id}  ${r.status ?? 'active'}  ${r.cloned ? r.path : r.url ? `not cloned (${r.url})` : 'not cloned'}`);
    }
    return 0;
  }
  if (sub === 'move' || sub === 'mv') {
    if (isAgentSession()) {
      err('deir project move is the human\'s decision; run it from your own terminal.');
      return 3;
    }
    const a = parse(rest, { org: { type: 'string' }, none: { type: 'boolean' }, from: { type: 'string' }, 'from-none': { type: 'boolean' }, json: { type: 'boolean' } });
    if (a.str('org') && a.bool('none')) throw new UsageError('give --org <org> or --none, not both');
    if (!a.str('org') && !a.bool('none')) throw new UsageError(USAGE);
    const to = a.bool('none') ? null : (a.str('org') ?? null);
    if (to && !companyExists(to, home)) throw new UsageError(`no organization ${to}`);
    // Which project: the argument, else the project of the current folder.
    let id = a.positionals[0];
    let from: string | null | undefined = a.bool('from-none') ? null : a.str('from');
    if (!id) {
      const root = findProjectRoot(process.cwd());
      if (!root) throw new UsageError(USAGE);
      const here = loadProject(root);
      id = here.id;
      if (from === undefined) from = here.company;
    }
    if (from === undefined) {
      const scopes = scopesOfProject(id, home);
      if (!scopes.length) throw new UsageError(`no project ${id}`);
      if (scopes.length > 1) throw new UsageError(`${id} is registered in several places (${scopes.map((s) => s ?? 'standalone').join(', ')}); say which with --from <org> or --from-none`);
      from = scopes[0] ?? null;
    }
    const r = moveProject(id, from, to, home);
    const members = moveProjectMembers(id, from, to, home);
    const lines = [`moved ${id}: ${from ?? '(standalone)'} -> ${to ?? '(standalone)'}`];
    if (members) lines.push(`${members} project member(s) moved with it`);
    if (r.root) {
      eventStore(r.root).append({ type: 'project.move', actor: 'human:cli', data: { project: id, from, to } });
      const ctx = loadContext(r.root, home);
      syncProject(ctx, { githooks: false });
      lines.push(`updated ${r.root}/.deir/project.yaml and re-rendered the agents for ${to ? `the ${ctx.company.name} roster` : 'the workspace roster'}`);
      lines.push(`stack: ${stackLine(ctx.project.stack)}`);
    } else lines.push('the repo is not cloned or not initialized here; "deir init" in the clone picks up the new organization');
    lines.push(to ? `budget: the project keeps its own budget; ${to}'s budget now applies too` : 'budget: only the project\'s own budget applies now (no organization budget)');
    if (a.bool('json')) outJson({ ...r, membersMoved: members });
    else out(...lines);
    return 0;
  }
  throw new UsageError(USAGE);
}
