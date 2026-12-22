// Roles and permissions. One small rule table: owner > admin > member > viewer, per organization.
// Pure functions, so the office, the CLI and a future server all ask the same question: can(...).

/** Roles a person can have in an organization, strongest first. */
export const ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Things a person can do in an organization. */
export const ACTIONS = [
  'read',
  'request_approval',
  'decide_approval',
  'swap_capability',
  'invite_members',
  'manage_members',
  'manage_org',
  'edit_project',
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * The rule table. viewer reads; member also requests approvals and edits projects; admin also decides
 * approvals, swaps skills and invites people (never as owner: inviteRoles); owner also manages members and
 * the organization itself (rename, delete).
 */
const ALLOWED: Record<Role, readonly Action[]> = {
  viewer: ['read'],
  member: ['read', 'request_approval', 'edit_project'],
  admin: ['read', 'request_approval', 'edit_project', 'decide_approval', 'swap_capability', 'invite_members'],
  owner: ['read', 'request_approval', 'edit_project', 'decide_approval', 'swap_capability', 'invite_members', 'manage_members', 'manage_org'],
};

/**
 * The roles a person may give with an invite to an organization: an owner (or the workspace owner) any role,
 * an admin any role but owner (admins do everything except changing owners), anyone else none.
 */
export function inviteRoles(user: Principal | null | undefined, org: string): Role[] {
  if (!user) return [];
  const role = roleIn(user, org);
  if (!role || !roleAllows(role, 'invite_members')) return [];
  return roleAllows(role, 'manage_members') ? [...ROLES] : ROLES.filter((r) => r !== 'owner');
}

/** True for a known role. */
export function isRole(v: string): v is Role {
  return (ROLES as readonly string[]).includes(v);
}

/** True for a known action. */
export function isAction(v: string): v is Action {
  return (ACTIONS as readonly string[]).includes(v);
}

/** True when the role allows the action. */
export function roleAllows(role: Role, action: Action): boolean {
  return ALLOWED[role].includes(action);
}

/** Actions a role allows, in table order. */
export function actionsOf(role: Role): Action[] {
  return [...ALLOWED[role]];
}

/**
 * Who is asking. `workspaceOwner` is the person who owns the whole install: the person running the
 * office in local mode, or the account made on the setup page in server mode. They own every
 * organization. `roles` holds the person's role per organization id.
 */
export interface Principal {
  id: string;
  name: string;
  /** Local mode: the avatar color the owner picked in Profile. */
  color?: string;
  email?: string;
  workspaceOwner: boolean;
  roles: Record<string, Role>;
  /**
   * Roles given on single projects, by project key ("org/id", or "-/id" for a standalone project). A
   * project role adds to the organization role (the stronger one counts) and is the only way, besides
   * owning the workspace, to reach a standalone project.
   */
  projectRoles?: Record<string, Role>;
}

/** The role a principal has in an organization, or null when they are not a member. */
export function roleIn(user: Principal, org: string): Role | null {
  if (user.workspaceOwner) return 'owner';
  return user.roles[org] ?? null;
}

/** Can this person do this action in this organization? Non-members can do nothing. */
export function can(user: Principal | null | undefined, action: Action, org: string): boolean {
  if (!user) return false;
  const role = roleIn(user, org);
  return role !== null && roleAllows(role, action);
}

/** The stronger of two roles (null counts as no role). */
export function strongerRole(a: Role | null, b: Role | null): Role | null {
  if (!a) return b;
  if (!b) return a;
  return ROLES.indexOf(a) <= ROLES.indexOf(b) ? a : b;
}

/** Key of a project for project memberships: "org/id", or "-/id" for a standalone project. */
export function projectRoleKey(org: string | null, project: string): string {
  return `${org ?? '-'}/${project}`;
}

/**
 * The role a principal has on one project: the workspace owner owns every project; otherwise the
 * stronger of their organization role (none for a standalone project) and their project role.
 */
export function roleInProject(user: Principal, org: string | null, project: string): Role | null {
  if (user.workspaceOwner) return 'owner';
  const orgRole = org ? user.roles[org] ?? null : null;
  return strongerRole(orgRole, user.projectRoles?.[projectRoleKey(org, project)] ?? null);
}

/**
 * Can this person do this action on this project? For a project of an organization, their organization
 * role or their project role; for a standalone project (org null), only the workspace owner and explicit
 * project members.
 */
export function canProject(user: Principal | null | undefined, action: Action, org: string | null, project: string): boolean {
  if (!user) return false;
  const role = roleInProject(user, org, project);
  return role !== null && roleAllows(role, action);
}

/** The id recorded for the local workspace owner (local mode, chat and terminal decisions). */
export const LOCAL_USER_ID = 'local';

/**
 * The principal of local mode: the person at this machine, owner of everything. `name` is the one they gave
 * (else git's or the OS account's, identity.ts); empty means none, and the dashboard says "Boss", never "Local".
 */
export function localPrincipal(name = '', color?: string): Principal {
  return { id: LOCAL_USER_ID, name, ...(color ? { color } : {}), workspaceOwner: true, roles: {} };
}
