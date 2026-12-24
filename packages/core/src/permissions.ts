// Roles and permissions. One rule table (ALLOWED) says what each role may do in an organization or on a
// project; the office, the CLI, the server and the dashboard (through the members list) all read it.
// Pure functions, so every caller asks the same question: can(...).

/**
 * Roles a person can have in an organization or on a project, strongest first. The order is the rank: nobody
 * sees or revokes the devices of someone ranked above them, and of two roles the earlier one is "stronger".
 * approver and billing are narrow roles: an approver decides the gates (GATE_KINDS) but nothing about money,
 * skills or releases, and manages no people; billing sets budgets and reads, nothing else.
 */
export const ROLES = ['owner', 'admin', 'approver', 'billing', 'member', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

/** Things a person can do in an organization. */
export const ACTIONS = [
  'read',
  'request_approval',
  'edit_project',
  'decide_gate',
  'decide_approval',
  'decide_budget',
  'swap_capability',
  'change_sync',
  'manage_budget',
  'invite_members',
  'see_team_devices',
  'manage_members',
  'manage_org',
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * The approval kinds that are gates: the spec (G1), the plan (G2) and the design (GD). decide_gate covers
 * these, decide_budget covers budget raises (owner only: billing sets budgets but approves no raise), and
 * decide_approval covers every other kind (skills, stack, releases, marketing, ...).
 */
export const GATE_KINDS: readonly string[] = ['G1', 'G2', 'GD'];

/**
 * The rule table, the only one. viewer reads; member also requests approvals and edits projects; billing reads
 * and sets budgets; approver is a member who also decides the gates; admin also decides every other approval
 * except budget raises, swaps skills, turns a project's sync on or off, invites people (inviteRoles) and sees the devices of the
 * people it outranks; owner also decides budget raises, sets budgets, manages members and the organization itself
 * (staffing, flows, sessions, rename, delete).
 */
const ALLOWED: Record<Role, readonly Action[]> = {
  viewer: ['read'],
  member: ['read', 'request_approval', 'edit_project'],
  billing: ['read', 'manage_budget'],
  approver: ['read', 'request_approval', 'edit_project', 'decide_gate'],
  admin: ['read', 'request_approval', 'edit_project', 'decide_gate', 'decide_approval', 'swap_capability', 'change_sync', 'invite_members', 'see_team_devices'],
  owner: [...ACTIONS],
};

/** One row of the rule table, as the dashboard shows it: a role, its rank (0 is the weakest) and what it may do. */
export interface RoleRule {
  role: Role;
  rank: number;
  actions: Action[];
}

/** The rule table, weakest role first. */
export function roleTable(): RoleRule[] {
  return [...ROLES].reverse().map((role) => ({ role, rank: roleRank(role), actions: actionsOf(role) }));
}

/** A role's rank: 0 for the weakest (viewer), higher is stronger. */
export function roleRank(role: Role): number {
  return ROLES.length - 1 - ROLES.indexOf(role);
}

/**
 * The roles a person may give with an invite to an organization: an owner (or the workspace owner) any role,
 * an admin any role but owner, anyone else none.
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

/** The action that deciding an approval of this kind needs. */
export function decideAction(kind: string): Action {
  if (GATE_KINDS.includes(kind)) return 'decide_gate';
  return kind === 'budget' ? 'decide_budget' : 'decide_approval';
}

/** True when the role may decide an approval of this kind. */
export function canDecide(role: Role, kind: string): boolean {
  return roleAllows(role, decideAction(kind));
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
 * role or their project role (either one allowing it is enough); for a standalone project (org null), only the workspace owner and explicit
 * project members.
 */
export function canProject(user: Principal | null | undefined, action: Action, org: string | null, project: string): boolean {
  if (!user) return false;
  if (user.workspaceOwner) return true;
  // Either role counts: a narrow role (billing) does not hide what the other role allows, and the other way round.
  const orgRole = org ? user.roles[org] ?? null : null;
  const projectRole = user.projectRoles?.[projectRoleKey(org, project)] ?? null;
  return [orgRole, projectRole].some((r) => r !== null && roleAllows(r, action));
}

/** Can this person decide an approval of this kind on this project? */
export function canDecideOn(user: Principal | null | undefined, kind: string, org: string | null, project: string): boolean {
  return canProject(user, decideAction(kind), org, project);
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
