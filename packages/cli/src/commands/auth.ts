// deir user add|list|passwd and deir member add|remove|list: accounts and roles for the office's server
// mode. For a human at a terminal only: they refuse to run inside an agent session, and the PreToolUse
// guard blocks agents from calling them or touching DEIR_HOME/auth.
import {
  companyExists, consoleMailer, createResetToken, createUser, deirHome, findProjectEntry, findUserByEmail, getUser, isRole, listMembers,
  listProjectMembers, listUsers, publicUser, removeMember, removeProjectMember, ROLES, scopesOfProject, setMember, setPassword,
  setProjectMember, workspaceOwnerId,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, readNewPassword, UsageError } from '../args.js';

function refuseAgents(cmd: string): boolean {
  if (!isAgentSession()) return false;
  err(`deir ${cmd} is for a human at a terminal, not for an agent session.`);
  return true;
}

/** The office's address for links: --base-url, DEIR_OFFICE_URL, or the local default. */
function officeBase(given: string | undefined): string {
  const base = (given ?? process.env.DEIR_OFFICE_URL ?? 'http://127.0.0.1:4417').replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/.test(base)) throw new UsageError('--base-url must be an http(s) address, e.g. https://office.example.com');
  return base;
}

/** deir user add|list|passwd|reset-link */
export async function userCommand(argv: string[]): Promise<number> {
  if (refuseAgents('user')) return 3;
  const [sub, ...rest] = argv;
  const home = deirHome();
  if (sub === 'add') {
    const a = parse(rest, { email: { type: 'string' }, name: { type: 'string' }, 'workspace-owner': { type: 'boolean' } });
    const email = a.need('email');
    if (a.bool('workspace-owner') && workspaceOwnerId(home)) throw new UsageError('this install already has a workspace owner');
    const password = await readNewPassword();
    const user = createUser({ name: a.str('name') ?? email, email, password, workspaceOwner: a.bool('workspace-owner') }, home);
    out(`created user ${user.id} <${user.email}>${a.bool('workspace-owner') ? ' (workspace owner: owns every organization)' : ''}`, `Give them a role with "deir member add --org <id> --email ${user.email} --role member".`);
    return 0;
  }
  if (sub === 'list') {
    const a = parse(rest, { json: { type: 'boolean' } });
    const owner = workspaceOwnerId(home);
    const users = listUsers(home).map((u) => ({ ...publicUser(u), workspaceOwner: u.id === owner }));
    if (a.bool('json')) outJson(users);
    else out(...(users.length ? users.map((u) => `${u.id}  ${u.email}  ${u.name}${u.workspaceOwner ? '  (workspace owner)' : ''}`) : ['no users (local mode needs none; server mode offers a setup link)']));
    return 0;
  }
  if (sub === 'passwd') {
    const a = parse(rest, { email: { type: 'string' } });
    const user = findUserByEmail(a.need('email'), home);
    if (!user) throw new UsageError(`no user with email ${a.need('email')}`);
    setPassword(user.id, await readNewPassword(), home);
    out(`password changed for ${user.email}; their sessions were ended`);
    return 0;
  }
  if (sub === 'reset-link') {
    // A single-use link (30 minutes) for a person who forgot their password. Email sending is out of
    // scope: the link is printed for the workspace owner to pass on.
    const a = parse(rest, { email: { type: 'string' }, 'base-url': { type: 'string' } });
    const email = a.positionals[0] ?? a.need('email');
    const base = officeBase(a.str('base-url'));
    const reset = createResetToken(email, home);
    if (!reset) throw new UsageError(`no user with email ${email}`);
    await consoleMailer((line) => out(line)).sendPasswordReset({ email: reset.user.email, name: reset.user.name }, `${base}/reset?token=${reset.token}`, reset.expiresAt);
    out('Send it to them privately. Using it ends all their sessions; a newer link replaces this one.');
    return 0;
  }
  throw new UsageError('usage: deir user add --email <e> [--name <n>] [--workspace-owner] | list [--json] | passwd --email <e>  (password from the terminal, or the first line of stdin) | reset-link <email> [--base-url <office url>]');
}

/** deir member add|remove|list --project <id> [--org <id>]: roles on one project. */
function projectMemberCommand(sub: string | undefined, a: { str(n: string): string | undefined; need(n: string): string; bool(n: string): boolean }, home: string): number {
  const project = a.need('project');
  // The project's scope: --org, else wherever the project is registered (standalone when it has no org).
  let org: string | null;
  if (a.str('org')) {
    org = a.str('org') ?? null;
    if (!findProjectEntry(org, project, home)) throw new UsageError(`no project ${org}/${project}`);
  } else {
    const scopes = scopesOfProject(project, home);
    if (!scopes.length) throw new UsageError(`no project ${project}`);
    if (scopes.length > 1) throw new UsageError(`${project} is registered in several places (${scopes.map((x) => x ?? 'standalone').join(', ')}); add --org <id>`);
    org = scopes[0] ?? null;
  }
  const label = org ? `${org}/${project}` : `${project} (standalone)`;
  if (sub === 'add') {
    const role = a.str('role') ?? 'member';
    if (!isRole(role)) throw new UsageError(`--role must be one of ${ROLES.join(', ')}`);
    const user = findUserByEmail(a.need('email'), home);
    if (!user) throw new UsageError(`no user with email ${a.need('email')}; create one with "deir user add"`);
    setProjectMember(org, project, user.id, role, home);
    out(`${user.email} is ${role} of project ${label}`);
    return 0;
  }
  if (sub === 'remove') {
    const user = findUserByEmail(a.need('email'), home);
    if (!user || !removeProjectMember(org, project, user.id, home)) throw new UsageError(`${a.need('email')} has no role on project ${label}`);
    out(`${user.email} taken off project ${label}`);
    return 0;
  }
  if (sub === 'list') {
    const rows = listProjectMembers(org, project, home).map((m) => ({ ...m, email: getUser(m.userId, home)?.email ?? '' }));
    if (a.bool('json')) outJson({ org, project, workspaceOwner: workspaceOwnerId(home) ?? null, members: rows });
    else out(...(rows.length ? rows.map((m) => `${m.email}  ${m.role}`) : [`no project members of ${label}${org ? ` (members of ${org} reach it through the organization)` : ' (only the workspace owner reaches it)'}`]));
    return 0;
  }
  throw new UsageError('usage: deir member add --project <id> [--org <id>] --email <e> --role owner|admin|approver|billing|member|viewer | remove --project <id> [--org <id>] --email <e> | list --project <id> [--org <id>] [--json]');
}

/** deir member add|remove|list --org <id>, or --project <id> for a role on one project */
export function memberCommand(argv: string[]): number {
  if (refuseAgents('member')) return 3;
  const [sub, ...rest] = argv;
  const home = deirHome();
  const a = parse(rest, { org: { type: 'string' }, project: { type: 'string' }, email: { type: 'string' }, role: { type: 'string' }, json: { type: 'boolean' } });
  if (a.str('project')) return projectMemberCommand(sub, a, home);
  const org = a.need('org');
  if (!companyExists(org, home)) throw new UsageError(`no organization ${org}`);
  if (sub === 'add') {
    const role = a.str('role') ?? 'member';
    if (!isRole(role)) throw new UsageError(`--role must be one of ${ROLES.join(', ')}`);
    const user = findUserByEmail(a.need('email'), home);
    if (!user) throw new UsageError(`no user with email ${a.need('email')}; create one with "deir user add"`);
    setMember(org, user.id, role, home);
    out(`${user.email} is ${role} of ${org}`);
    return 0;
  }
  if (sub === 'remove') {
    const user = findUserByEmail(a.need('email'), home);
    if (!user || !removeMember(org, user.id, home)) throw new UsageError(`${a.need('email')} is not a member of ${org}`);
    out(`${user.email} removed from ${org}`);
    return 0;
  }
  if (sub === 'list') {
    const owner = workspaceOwnerId(home);
    const rows = listMembers(org, home).map((m) => ({ ...m, email: getUser(m.userId, home)?.email ?? '' }));
    if (a.bool('json')) outJson({ org, workspaceOwner: owner ?? null, members: rows });
    else {
      const ownerUser = owner ? getUser(owner, home) : undefined;
      out(
        ...(ownerUser ? [`${ownerUser.email}  owner (workspace owner)`] : []),
        ...rows.filter((m) => m.userId !== owner).map((m) => `${m.email}  ${m.role}`),
      );
      if (!ownerUser && !rows.length) out(`no members of ${org}`);
    }
    return 0;
  }
  throw new UsageError('usage: deir member add --org <id> --email <e> --role owner|admin|approver|billing|member|viewer | remove --org <id> --email <e> | list --org <id> [--json]');
}
