// Accounts for the office's server mode: users, memberships and sessions in DEIR_HOME/deir.db (the old
// DEIR_HOME/auth/*.json files are imported once), never in a repo. Passwords are hashed with scrypt and a
// random salt (node:crypto). Session tokens are random; only their sha256 is stored, so a copy of the database
// does not log anyone in.
import crypto from 'node:crypto';
import path from 'node:path';
import { deirHome } from './paths.js';
import { nowIso } from './util/fs.js';
import { readSetting, writeSetting } from './db/settings.js';
import { asArray, asRecord, asString, optString } from './util/coerce.js';
import { sha256 } from './util/hash.js';
import { isRole, projectRoleKey, type Principal, type Role } from './permissions.js';

/** A stored user. `passwordHash` never leaves this module through the office API. */
export interface User {
  id: string;
  name: string;
  email: string;
  /** Path of the profile picture, relative to the office's avatar folder (e.g. "avatars/u-1.png"). */
  avatar?: string;
  passwordHash: string;
  createdAt: string;
}

/** A user without the password hash. */
export type PublicUser = Omit<User, 'passwordHash'>;

/** One person's role in one organization. */
export interface Membership {
  orgId: string;
  userId: string;
  role: Role;
}

/**
 * One person's role on one project (in addition to any organization role). The only way, besides owning
 * the workspace, to reach a standalone project. `org` is null for a standalone project.
 */
export interface ProjectMembership {
  org: string | null;
  project: string;
  userId: string;
  role: Role;
}

/** A stored session: the sha256 of the token, never the token itself. */
export interface Session {
  /** A random id to name the session in lists and when revoking it (not the token). */
  id: string;
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  /** The browser that signed in, when known (shown in the session list). */
  userAgent?: string;
  ip?: string;
}

/** A session as the owner sees it in a list. */
export interface SessionInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent?: string;
  ip?: string;
  /** True for the session the request came with. */
  current: boolean;
}

/** A stored password reset: single use, only the sha256 of the token is kept. */
export interface PasswordReset {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

/**
 * An invite to join an organization with a role: single use, only the sha256 of the token is kept. Once an
 * owner account exists, an invite is the only way into the office besides "deir user add" at a terminal.
 */
export interface Invite {
  id: string;
  tokenHash: string;
  email: string;
  orgId: string;
  role: Role;
  /** Who made it (a user id). */
  by: string;
  createdAt: string;
  expiresAt: string;
}

/** An invite as the dashboard lists it: no token hash. */
export type PublicInvite = Omit<Invite, 'tokenHash'>;

/** How long an invite link works. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a reset link works. */
export const RESET_TTL_MS = 30 * 60 * 1000;

/** How long a session lasts. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Shortest password accepted. */
export const MIN_PASSWORD_LENGTH = 10;

/** The old files of DEIR_HOME/auth, imported once: accounts now live in DEIR_HOME/deir.db. */
export function authPaths(home: string = deirHome()) {
  const dir = path.join(home, 'auth');
  return {
    dir,
    users: path.join(dir, 'users.json'),
    members: path.join(dir, 'members.json'),
    sessions: path.join(dir, 'sessions.json'),
    resets: path.join(dir, 'resets.json'),
  };
}

// ---------------------------------------------------------------------------------------------------
// Passwords

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;

/** Hash a password: "scrypt$N$r$p$salt$hash" (salt and hash in base64). */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

/** Check a password against a stored hash, in constant time. False for any malformed hash. */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0)) return false;
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const expected = Buffer.from(parts[5] ?? '', 'base64');
  if (!salt.length || !expected.length) return false;
  try {
    const got = crypto.scryptSync(password, salt, expected.length, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 });
    return crypto.timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

/** Why a password is not acceptable, or null. */
export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `a password needs at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length > 1024) return 'a password can have at most 1024 characters';
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Users

interface UsersFile {
  workspaceOwner?: string;
  users: User[];
}

function readUsersFile(home: string): UsersFile {
  const raw = asRecord(readSetting(home, 'auth:users', authPaths(home).users) ?? {});
  const users: User[] = [];
  for (const u of asArray(raw.users)) {
    const r = asRecord(u);
    const id = asString(r.id);
    const email = asString(r.email);
    if (!id || !email) continue;
    const avatar = optString(r.avatar);
    users.push({ id, name: asString(r.name, email), email, ...(avatar ? { avatar } : {}), passwordHash: asString(r.passwordHash), createdAt: asString(r.createdAt) });
  }
  const owner = optString(raw.workspaceOwner);
  return { ...(owner ? { workspaceOwner: owner } : {}), users };
}

function writeUsersFile(home: string, data: UsersFile): void {
  writeSetting(home, 'auth:users', { version: 1, ...data }, authPaths(home).users);
}

/** Lowercase, trimmed email. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function checkEmail(email: string): string {
  const e = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error(`not an email address: "${email}"`);
  return e;
}

/** The user without the password hash. */
export function publicUser(u: User): PublicUser {
  return { id: u.id, name: u.name, email: u.email, ...(u.avatar ? { avatar: u.avatar } : {}), createdAt: u.createdAt };
}

/** Why an avatar path is not acceptable, or null. A relative path of plain characters, no "..". */
export function avatarProblem(avatar: string): string | null {
  if (avatar.length > 256) return 'the avatar path can have at most 256 characters';
  if (!/^[A-Za-z0-9._/-]+$/.test(avatar)) return 'the avatar path may use letters, digits, dot, dash, underscore and slash only';
  if (avatar.startsWith('/') || avatar.split('/').some((p) => p === '..' || p === '')) return 'the avatar path must be relative, with no ".." or empty parts';
  if (!/\.(png|jpe?g|webp|gif)$/i.test(avatar)) return 'the avatar must be a .png, .jpg, .webp or .gif file';
  return null;
}

/**
 * Change a user's profile: name, email (must stay unique) and avatar path ("" removes it).
 * Returns the updated user.
 */
export function updateProfile(userId: string, change: { name?: string; email?: string; avatar?: string }, home: string = deirHome()): User {
  const file = readUsersFile(home);
  const user = file.users.find((u) => u.id === userId);
  if (!user) throw new Error(`no user ${userId}`);
  if (change.name !== undefined) {
    const name = change.name.trim();
    if (!name) throw new Error('the name cannot be empty');
    if (name.length > 100) throw new Error('the name can have at most 100 characters');
    user.name = name;
  }
  if (change.email !== undefined) {
    const email = checkEmail(change.email);
    if (file.users.some((u) => u.id !== userId && u.email === email)) throw new Error(`a user with email ${email} already exists`);
    user.email = email;
  }
  if (change.avatar !== undefined) {
    if (change.avatar === '') delete user.avatar;
    else {
      const problem = avatarProblem(change.avatar);
      if (problem) throw new Error(problem);
      user.avatar = change.avatar;
    }
  }
  writeUsersFile(home, file);
  return user;
}

/** Every user, oldest first. */
export function listUsers(home: string = deirHome()): User[] {
  return readUsersFile(home).users;
}

/** True when no account exists yet (server mode then offers the one-time setup page). */
export function hasUsers(home: string = deirHome()): boolean {
  return listUsers(home).length > 0;
}

/** A user by id. */
export function getUser(id: string, home: string = deirHome()): User | undefined {
  return listUsers(home).find((u) => u.id === id);
}

/** A user by email (case-insensitive). */
export function findUserByEmail(email: string, home: string = deirHome()): User | undefined {
  const e = normalizeEmail(email);
  return listUsers(home).find((u) => u.email === e);
}

/** The id of the workspace owner, if one was set (the setup account). */
export function workspaceOwnerId(home: string = deirHome()): string | undefined {
  return readUsersFile(home).workspaceOwner;
}

/**
 * Create a user. With `workspaceOwner`, the user owns every organization of this install (the setup
 * account). Throws for a bad email, a weak password or an email that is taken.
 */
export function createUser(
  input: { name: string; email: string; password: string; workspaceOwner?: boolean },
  home: string = deirHome(),
): User {
  const email = checkEmail(input.email);
  const problem = passwordProblem(input.password);
  if (problem) throw new Error(problem);
  const file = readUsersFile(home);
  if (file.users.some((u) => u.email === email)) throw new Error(`a user with email ${email} already exists`);
  const user: User = {
    id: `u-${crypto.randomBytes(6).toString('hex')}`,
    name: input.name.trim() || email,
    email,
    passwordHash: hashPassword(input.password),
    createdAt: nowIso(),
  };
  file.users.push(user);
  if (input.workspaceOwner && !file.workspaceOwner) file.workspaceOwner = user.id;
  writeUsersFile(home, file);
  return user;
}

/** Set a new password and end every session of that user. */
export function setPassword(userId: string, password: string, home: string = deirHome()): void {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const file = readUsersFile(home);
  const user = file.users.find((u) => u.id === userId);
  if (!user) throw new Error(`no user ${userId}`);
  user.passwordHash = hashPassword(password);
  writeUsersFile(home, file);
  deleteSessionsOf(userId, home);
}

/** Thrown when the current password given for a change is wrong. */
export class WrongPasswordError extends Error {
  constructor() {
    super('the current password is wrong');
  }
}

/**
 * Change a password: the current password is required. Every session of the user ends except the
 * one named by `keepToken` (the session making the change).
 */
export function changePassword(userId: string, current: string, next: string, home: string = deirHome(), keepToken?: string): void {
  const user = getUser(userId, home);
  if (!user) throw new Error(`no user ${userId}`);
  if (!verifyPassword(current, user.passwordHash)) throw new WrongPasswordError();
  if (current === next) throw new Error('the new password is the same as the current one');
  const problem = passwordProblem(next);
  if (problem) throw new Error(problem);
  const file = readUsersFile(home);
  const u = file.users.find((x) => x.id === userId);
  if (!u) throw new Error(`no user ${userId}`);
  u.passwordHash = hashPassword(next);
  writeUsersFile(home, file);
  deleteSessionsOf(userId, home, keepToken ? sha256(keepToken) : undefined);
}

/** The user whose email and password match, or null. Spends the same time when the email is unknown. */
export function authenticate(email: string, password: string, home: string = deirHome()): User | null {
  const user = findUserByEmail(email, home);
  if (!user) {
    verifyPassword(password, dummyHash());
    return null;
  }
  return verifyPassword(password, user.passwordHash) ? user : null;
}

// Made on first use, so loading @deir/core (every hook run) does not pay for an scrypt.
let dummy: string | undefined;
function dummyHash(): string {
  dummy ??= hashPassword('not-a-real-password-just-for-timing');
  return dummy;
}

// ---------------------------------------------------------------------------------------------------
// Memberships

interface MembersFile {
  members: Membership[];
  projects: ProjectMembership[];
}

function readMembersFile(home: string): MembersFile {
  const raw = asRecord(readSetting(home, 'auth:members', authPaths(home).members) ?? {});
  const members: Membership[] = [];
  for (const m of asArray(raw.members)) {
    const r = asRecord(m);
    const role = asString(r.role);
    const orgId = asString(r.orgId);
    const userId = asString(r.userId);
    if (orgId && userId && isRole(role)) members.push({ orgId, userId, role });
  }
  const projects: ProjectMembership[] = [];
  for (const m of asArray(raw.projects)) {
    const r = asRecord(m);
    const role = asString(r.role);
    const project = asString(r.project);
    const userId = asString(r.userId);
    if (project && userId && isRole(role)) projects.push({ org: asString(r.org) || null, project, userId, role });
  }
  return { members, projects };
}

function readMembers(home: string): Membership[] {
  return readMembersFile(home).members;
}

function writeMembersFile(home: string, file: MembersFile): void {
  writeSetting(home, 'auth:members', { version: 1, members: file.members, projects: file.projects }, authPaths(home).members);
}

function writeMembers(home: string, members: Membership[]): void {
  writeMembersFile(home, { ...readMembersFile(home), members });
}

const sameProject = (m: ProjectMembership, org: string | null, project: string) => m.org === org && m.project === project;

/** Explicit members of one project (org null: a standalone project). */
export function listProjectMembers(org: string | null, project: string, home: string = deirHome()): ProjectMembership[] {
  return readMembersFile(home).projects.filter((m) => sameProject(m, org, project));
}

/** Give a person a role on one project, or change it. */
export function setProjectMember(org: string | null, project: string, userId: string, role: Role, home: string = deirHome()): ProjectMembership {
  if (!isRole(role)) throw new Error(`unknown role "${String(role)}"`);
  if (!getUser(userId, home)) throw new Error(`no user ${userId}`);
  const file = readMembersFile(home);
  const m: ProjectMembership = { org, project, userId, role };
  file.projects = [...file.projects.filter((x) => !(sameProject(x, org, project) && x.userId === userId)), m];
  writeMembersFile(home, file);
  return m;
}

/** Remove a person's project role. Returns false when they had none. */
export function removeProjectMember(org: string | null, project: string, userId: string, home: string = deirHome()): boolean {
  const file = readMembersFile(home);
  const kept = file.projects.filter((x) => !(sameProject(x, org, project) && x.userId === userId));
  if (kept.length === file.projects.length) return false;
  writeMembersFile(home, { ...file, projects: kept });
  return true;
}

/** Carry a project's memberships along when it moves between organizations (or in or out of one). */
export function moveProjectMembers(project: string, from: string | null, to: string | null, home: string = deirHome()): number {
  const file = readMembersFile(home);
  let moved = 0;
  // A member already listed on the target keeps the target's role.
  const onTarget = new Set(file.projects.filter((m) => sameProject(m, to, project)).map((m) => m.userId));
  file.projects = file.projects.flatMap((m) => {
    if (!sameProject(m, from, project)) return [m];
    if (onTarget.has(m.userId)) return [];
    moved++;
    return [{ ...m, org: to }];
  });
  if (moved || file.projects.length) writeMembersFile(home, file);
  return moved;
}

/** Members of an organization (explicit memberships; the workspace owner owns every org besides). */
export function listMembers(orgId: string, home: string = deirHome()): Membership[] {
  return readMembers(home).filter((m) => m.orgId === orgId);
}

/** Add a member or change their role. */
export function setMember(orgId: string, userId: string, role: Role, home: string = deirHome()): Membership {
  if (!isRole(role)) throw new Error(`unknown role "${String(role)}"`);
  if (!getUser(userId, home)) throw new Error(`no user ${userId}`);
  const members = readMembers(home).filter((m) => !(m.orgId === orgId && m.userId === userId));
  const m: Membership = { orgId, userId, role };
  members.push(m);
  writeMembers(home, members);
  return m;
}

/** Remove a member. Returns false when they were not a member. */
export function removeMember(orgId: string, userId: string, home: string = deirHome()): boolean {
  const all = readMembers(home);
  const kept = all.filter((m) => !(m.orgId === orgId && m.userId === userId));
  if (kept.length === all.length) return false;
  writeMembers(home, kept);
  return true;
}

/** Build the principal of a user: their roles per organization and whether they own the workspace. */
export function principalFor(userId: string, home: string = deirHome()): Principal | null {
  const user = getUser(userId, home);
  if (!user) return null;
  const roles: Record<string, Role> = {};
  const file = readMembersFile(home);
  for (const m of file.members) if (m.userId === userId) roles[m.orgId] = m.role;
  const projectRoles: Record<string, Role> = {};
  for (const m of file.projects) if (m.userId === userId) projectRoles[projectRoleKey(m.org, m.project)] = m.role;
  return { id: user.id, name: user.name, email: user.email, workspaceOwner: workspaceOwnerId(home) === user.id, roles, projectRoles };
}

// ---------------------------------------------------------------------------------------------------
// Sessions

function readSessions(home: string): Session[] {
  const out: Session[] = [];
  for (const s of asArray(asRecord(readSetting(home, 'auth:sessions', authPaths(home).sessions) ?? {}).sessions)) {
    const r = asRecord(s);
    const tokenHash = asString(r.tokenHash);
    const userId = asString(r.userId);
    if (!tokenHash || !userId) continue;
    const session: Session = { id: asString(r.id) || `s-${tokenHash.slice(0, 12)}`, tokenHash, userId, createdAt: asString(r.createdAt), expiresAt: asString(r.expiresAt) };
    const ua = optString(r.userAgent);
    const ip = optString(r.ip);
    if (ua) session.userAgent = ua;
    if (ip) session.ip = ip;
    out.push(session);
  }
  return out;
}

function writeSessions(home: string, sessions: Session[]): void {
  writeSetting(home, 'auth:sessions', { version: 1, sessions }, authPaths(home).sessions);
}

function live(s: Session, now: number): boolean {
  return Date.parse(s.expiresAt) > now;
}

/** Start a session and return its token (shown once, as the cookie value). */
export function createSession(
  userId: string,
  home: string = deirHome(),
  ttlMs: number = SESSION_TTL_MS,
  meta: { userAgent?: string; ip?: string } = {},
): { token: string; session: Session } {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const session: Session = {
    id: `s-${crypto.randomBytes(6).toString('hex')}`,
    tokenHash: sha256(token),
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
    ...(meta.userAgent ? { userAgent: meta.userAgent.slice(0, 200) } : {}),
    ...(meta.ip ? { ip: meta.ip.slice(0, 64) } : {}),
  };
  writeSessions(home, [...readSessions(home).filter((s) => live(s, now)), session]);
  return { token, session };
}

/** The user of a live session token, or null. */
export function sessionUser(token: string, home: string = deirHome()): User | null {
  if (!token) return null;
  const hash = sha256(token);
  const s = readSessions(home).find((x) => x.tokenHash === hash);
  if (!s || !live(s, Date.now())) return null;
  return getUser(s.userId, home) ?? null;
}

/** End one session. */
export function deleteSession(token: string, home: string = deirHome()): void {
  if (!token) return;
  const hash = sha256(token);
  const all = readSessions(home);
  const kept = all.filter((s) => s.tokenHash !== hash);
  if (kept.length !== all.length) writeSessions(home, kept);
}

/** End every session of a user (after a password change), except the one with `exceptHash`. */
export function deleteSessionsOf(userId: string, home: string = deirHome(), exceptHash?: string): void {
  const all = readSessions(home);
  const kept = all.filter((s) => s.userId !== userId || (exceptHash !== undefined && s.tokenHash === exceptHash));
  if (kept.length !== all.length) writeSessions(home, kept);
}

/** The live sessions of a user, newest first; `currentToken` marks the one the request came with. */
export function listSessionsOf(userId: string, home: string = deirHome(), currentToken = ''): SessionInfo[] {
  const now = Date.now();
  const currentHash = currentToken ? sha256(currentToken) : '';
  return readSessions(home)
    .filter((s) => s.userId === userId && live(s, now))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      ...(s.userAgent ? { userAgent: s.userAgent } : {}),
      ...(s.ip ? { ip: s.ip } : {}),
      current: s.tokenHash === currentHash,
    }));
}

/** End one of the user's own sessions by its id. False when the user has no such session. */
export function revokeSession(userId: string, sessionId: string, home: string = deirHome()): boolean {
  const all = readSessions(home);
  const kept = all.filter((s) => !(s.userId === userId && s.id === sessionId));
  if (kept.length === all.length) return false;
  writeSessions(home, kept);
  return true;
}

// ---------------------------------------------------------------------------------------------------
// Password resets

function readResets(home: string): PasswordReset[] {
  const out: PasswordReset[] = [];
  for (const v of asArray(asRecord(readSetting(home, 'auth:resets', authPaths(home).resets) ?? {}).resets)) {
    const r = asRecord(v);
    const tokenHash = asString(r.tokenHash);
    const userId = asString(r.userId);
    if (tokenHash && userId) out.push({ tokenHash, userId, createdAt: asString(r.createdAt), expiresAt: asString(r.expiresAt) });
  }
  return out;
}

function writeResets(home: string, resets: PasswordReset[]): void {
  writeSetting(home, 'auth:resets', { version: 1, resets }, authPaths(home).resets);
}

/**
 * Make a single-use reset token for the account with this email (30 minutes by default). Only its
 * sha256 is stored; an older unused token of the same user stops working. Null for an unknown email.
 */
export function createResetToken(email: string, home: string = deirHome(), ttlMs: number = RESET_TTL_MS): { token: string; user: User; expiresAt: string } | null {
  const user = findUserByEmail(email, home);
  if (!user) return null;
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAt = new Date(now + ttlMs).toISOString();
  const kept = readResets(home).filter((r) => r.userId !== user.id && Date.parse(r.expiresAt) > now);
  writeResets(home, [...kept, { tokenHash: sha256(token), userId: user.id, createdAt: new Date(now).toISOString(), expiresAt }]);
  return { token, user, expiresAt };
}

/**
 * Use a reset token: set the new password, end every session of the user, and spend the token.
 * Throws for an unknown, used or expired token (they look the same) or a weak password.
 */
export function consumeResetToken(token: string, password: string, home: string = deirHome()): User {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const hash = sha256(token || '-');
  const now = Date.now();
  const all = readResets(home);
  const r = all.find((x) => x.tokenHash === hash);
  if (!token || !r || Date.parse(r.expiresAt) <= now) throw new Error('this reset link is not valid or has expired; ask for a new one');
  writeResets(home, all.filter((x) => x.tokenHash !== hash && Date.parse(x.expiresAt) > now));
  setPassword(r.userId, password, home);
  const user = getUser(r.userId, home);
  if (!user) throw new Error('the account of this reset link no longer exists');
  return user;
}

// ---------------------------------------------------------------------------------------------------
// Invites

function readInvites(home: string): Invite[] {
  const out: Invite[] = [];
  for (const v of asArray(asRecord(readSetting(home, 'auth:invites') ?? {}).invites)) {
    const r = asRecord(v);
    const role = asString(r.role);
    const inv = { id: asString(r.id), tokenHash: asString(r.tokenHash), email: asString(r.email), orgId: asString(r.orgId), by: asString(r.by), createdAt: asString(r.createdAt), expiresAt: asString(r.expiresAt) };
    if (inv.id && inv.tokenHash && inv.email && inv.orgId && isRole(role)) out.push({ ...inv, role });
  }
  return out;
}

/** Store the invites, dropping the expired ones. */
function writeInvites(home: string, invites: Invite[], now = Date.now()): void {
  writeSetting(home, 'auth:invites', { version: 1, invites: invites.filter((i) => Date.parse(i.expiresAt) > now) });
}

const publicInvite = ({ tokenHash: _hash, ...rest }: Invite): PublicInvite => rest;

/** Thrown when an invite names an email that has an account already: add the person as a member instead. */
export class AccountExistsError extends Error {
  constructor(email: string) {
    super(`${email} has an account already; add them as a member instead`);
  }
}

/**
 * Invite an email to an organization with a role (7 days by default). Returns the token once; only its sha256
 * is stored. A new invite for the same email and organization voids the older one. Throws for a bad email or
 * an email that has an account already. Who may invite is the caller's check (inviteRoles).
 */
export function createInvite(
  input: { email: string; orgId: string; role: Role; by: string },
  home: string = deirHome(),
  ttlMs: number = INVITE_TTL_MS,
): { token: string; invite: PublicInvite } {
  const email = checkEmail(input.email);
  if (!isRole(input.role)) throw new Error(`unknown role "${String(input.role)}"`);
  if (findUserByEmail(email, home)) throw new AccountExistsError(email);
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const invite: Invite = {
    id: `inv-${crypto.randomBytes(6).toString('hex')}`,
    tokenHash: sha256(token),
    email,
    orgId: input.orgId,
    role: input.role,
    by: input.by,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  };
  const kept = readInvites(home).filter((i) => !(i.email === email && i.orgId === input.orgId));
  writeInvites(home, [...kept, invite], now);
  return { token, invite: publicInvite(invite) };
}

/** Open invites of an organization, newest first. */
export function listInvites(orgId: string, home: string = deirHome()): PublicInvite[] {
  const now = Date.now();
  return readInvites(home)
    .filter((i) => i.orgId === orgId && Date.parse(i.expiresAt) > now)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(publicInvite);
}

/** Withdraw an open invite. Returns false when the organization has no such invite. */
export function revokeInvite(orgId: string, id: string, home: string = deirHome()): boolean {
  const all = readInvites(home);
  const kept = all.filter((i) => !(i.orgId === orgId && i.id === id));
  if (kept.length === all.length) return false;
  writeInvites(home, kept);
  return true;
}

const BAD_INVITE = 'this invite link is not valid or has expired; ask for a new one';

function liveInvite(token: string, home: string): Invite | undefined {
  if (!token) return undefined;
  const hash = sha256(token);
  const now = Date.now();
  return readInvites(home).find((i) => i.tokenHash === hash && Date.parse(i.expiresAt) > now);
}

/** What an invite link is for (the join page shows it), or null for an unknown, used or expired token. */
export function inviteFor(token: string, home: string = deirHome()): PublicInvite | null {
  const inv = liveInvite(token, home);
  return inv ? publicInvite(inv) : null;
}

/**
 * Use an invite: make the account (with the invited email), give it the invited role and spend the invite.
 * Throws for an unknown, used or expired token (they look the same), a weak password, or an email that got
 * an account meanwhile.
 */
export function acceptInvite(token: string, input: { name: string; password: string }, home: string = deirHome()): { user: User; membership: Membership } {
  const inv = liveInvite(token, home);
  if (!inv) throw new Error(BAD_INVITE);
  const user = createUser({ name: input.name, email: inv.email, password: input.password }, home);
  writeInvites(home, readInvites(home).filter((i) => i.tokenHash !== inv.tokenHash && i.email !== inv.email));
  return { user, membership: setMember(inv.orgId, user.id, inv.role, home) };
}

/** Sends password reset links. Email sending is out of scope in v0: implement this to add it. */
export interface Mailer {
  /** False for a mailer that delivers nothing (the office then tells people to ask the workspace owner). */
  readonly delivers: boolean;
  sendPasswordReset(to: { email: string; name: string }, link: string, expiresAt: string): Promise<void>;
}

/** Delivers nothing. The default. */
export const noopMailer: Mailer = {
  delivers: false,
  async sendPasswordReset() {
    // email sending is not part of v0
  },
};

/** Prints the reset link to a stream (the CLI's "deir user reset-link" uses it to show the link). */
export function consoleMailer(write: (line: string) => void = (l) => process.stderr.write(l + '\n')): Mailer {
  return {
    delivers: true,
    async sendPasswordReset(to, link, expiresAt) {
      write(`Password reset for ${to.email}: ${link}`);
      write(`The link works once, until ${expiresAt}.`);
    },
  };
}

/** Imports the old DEIR_HOME/auth files now ("deir data import"); each one also imports on first use. */
export function importLegacyAuth(home: string = deirHome()): void {
  readUsersFile(home);
  readMembersFile(home);
  readSessions(home);
  readResets(home);
}
