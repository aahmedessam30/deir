// The API client: every call to the office's JSON API goes through api() so the token, JSON handling,
// errors and "login required" are handled in one place. Typed helpers for the auth and account routes
// are at the bottom; later screens add their own next to them or call api() directly.
import { captureToken, forgetToken, requestHeaders, withTokenParam, type TokenStorage } from './session-token';
import { t } from './i18n';

/** An error answer from the server: the HTTP status, and its { error: { code, message, details } }. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown = null,
    /** snake_case, noun then problem (not_found, wrong_credentials); '' when the answer had none. */
    readonly code: string = '',
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The code, message and details of an error answer's body, when it has the server's shape. */
export function errorOf(data: unknown): { code: string; message: string; details: Record<string, unknown> } | null {
  if (!data || typeof data !== 'object' || !('error' in data)) return null;
  const e = (data as { error: unknown }).error;
  if (!e || typeof e !== 'object') return null;
  const { code, message, details } = e as { code?: unknown; message?: unknown; details?: unknown };
  if (typeof message !== 'string') return null;
  return { code: typeof code === 'string' ? code : '', message, details: details && typeof details === 'object' ? (details as Record<string, unknown>) : {} };
}

function storage(): TokenStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

let token = '';
let started = false;

/**
 * Read the local-mode token from the address bar once (then remove it from there) or from sessionStorage.
 * Call before the router starts, so the router never sees ?token=.
 */
export function initToken(): void {
  if (started) return;
  started = true;
  const cap = captureToken(window.location, storage());
  token = cap.token;
  if (cap.replaceSearch !== null) {
    const { pathname, hash } = window.location;
    window.history.replaceState(window.history.state, '', `${pathname}${cap.replaceSearch}${hash}`);
  }
}

/** The local-mode token ("" in server mode, or before initToken). */
export function currentToken(): string {
  return token;
}

/** Drop a token the office refused (it belongs to an earlier run of "deir office"). */
export function dropToken(): void {
  token = '';
  forgetToken(storage());
}

/** A same-origin URL that carries the token where headers cannot (EventSource). */
export function urlWithToken(path: string): string {
  return withTokenParam(path, token);
}

/** Fired on window when the office answers 401 (the session ended): the auth provider signs the app out. */
/** "?a=1&b=x" from the set values (undefined, null, '' and false are left out); '' when none is set. */
export function queryString(params: Record<string, string | number | boolean | null | undefined>): string {
  const q = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return q ? `?${q}` : '';
}

export const UNAUTHORIZED_EVENT = 'deir:unauthorized';

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Do not announce a 401 (used by the auth checks themselves). */
  quiet401?: boolean;
}

/** Call the office API. Resolves with the parsed JSON; rejects with ApiError on a non-2xx answer. */
export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const hasBody = opts.body !== undefined;
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    headers: requestHeaders(token, hasBody),
    credentials: 'same-origin',
    cache: 'no-store',
    ...(hasBody ? { body: JSON.stringify(opts.body) } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const err = errorOf(data);
    if (res.status === 401 && !opts.quiet401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new ApiError(res.status, err?.message ?? `${res.status} ${res.statusText}`.trim(), data, err?.code ?? '', err?.details ?? {});
  }
  return data as T;
}

/** The shortest password the server accepts (server mode). */
export const MIN_PASSWORD = 10;

/**
 * The text for the error codes whose message is always the same; the others (not_found, forbidden, ...)
 * name what they are about, so their message is shown as the server wrote it.
 */
const ERROR_TEXT: Record<string, () => string> = {
  wrong_credentials: () => t('Wrong email or password.'),
  wrong_password: () => t('The current password is wrong.'),
  email_taken: () => t('An account already has this email.'),
  setup_closed: () => t('Setup is closed: an owner account already exists.'),
  setup_token_wrong: () => t('The setup link is wrong or was already used.'),
  invite_invalid: () => t('This invite link is not valid, was already used or has expired. Ask for a new one.'),
  account_exists: () => t('This email has an account already. Add the person as a member instead.'),
  not_signed_in: () => t('Sign in to continue.'),
  phone_not_allowed: () => t('A phone cannot do this. Use the dashboard on the computer.'),
  token_required: () => t('Open the link "deir office" prints, once in this browser.'),
  cross_site_refused: () => t('This request did not come from the Deir office, so it was refused.'),
  host_not_allowed: () => t('This address is not one the Deir office answers to.'),
  body_too_large: () => t('The request is too large.'),
  internal_error: () => t('Something went wrong on the server.'),
  server_url_invalid: () => t('Enter the full server address, for example https://deir.example.com.'),
  server_url_insecure: () => t('Plain http:// is refused: the token would travel unencrypted. Use https://, or http://localhost for a server on this computer.'),
  link_code_invalid: () => t('This link code is not valid, was already used or has expired. Make a new one on the server.'),
  link_code_missing: () => t('Type the link code from the server.'),
  already_linked: () => t('This laptop is already linked. Unlink it first.'),
  server_unreachable: () => t('Cannot reach the server. Check the address and your connection.'),
  too_many_link_codes: () => t('You have 5 open link codes. Use one, or wait 10 minutes until they expire.'),
};

/** The message to show for any error thrown by api() or fetch. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return ERROR_TEXT[e.code]?.() ?? e.message;
  if (e instanceof Error) return e.name === 'TypeError' ? t('Cannot reach the Deir office. Is it still running?') : e.message;
  return String(e);
}

// ---- Types of the server API (apps/server/src/modules) ----

export type Mode = 'local' | 'server';
/** Account roles, strongest first (the rank order of ROLES in packages/core/src/permissions.ts). */
export type Role = 'owner' | 'admin' | 'approver' | 'billing' | 'member' | 'viewer';
export const ROLES: readonly Role[] = ['owner', 'admin', 'approver', 'billing', 'member', 'viewer'];

/** What a role may do (ACTIONS in packages/core/src/permissions.ts). */
export type Action =
  | 'read'
  | 'request_approval'
  | 'edit_project'
  | 'decide_gate'
  | 'decide_approval'
  | 'decide_budget'
  | 'swap_capability'
  | 'change_sync'
  | 'manage_budget'
  | 'invite_members'
  | 'see_team_devices'
  | 'manage_members'
  | 'manage_org';

/** One row of the office's rule table: a role, its rank (0 is the weakest) and what it may do. */
export interface RoleRule {
  role: Role;
  rank: number;
  actions: Action[];
}

/** The signed-in person as /api/auth/me returns it. */
export interface Principal {
  id: string;
  name: string;
  /** Local mode: the avatar color picked in Profile. */
  color?: string;
  email?: string;
  workspaceOwner: boolean;
  roles: Record<string, Role>;
  projectRoles?: Record<string, Role>;
}

export interface AuthStatus {
  mode: Mode;
  needsSetup: boolean;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  avatar?: string;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent?: string;
  ip?: string;
  current: boolean;
}

/** An open invite to an organization (server mode). */
export interface Invite {
  id: string;
  email: string;
  orgId: string;
  role: Role;
  by: string;
  createdAt: string;
  expiresAt: string;
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  workspaceOwner?: boolean;
}

export interface Company {
  id: string;
  name: string;
  template?: string;
  role: Role | null;
  /** How many agents it has, on or off. */
  agents: number;
  projects: ProjectEntry[];
}

export interface ProjectEntry {
  id: string;
  name?: string;
  status?: string;
  cloned?: boolean;
  [key: string]: unknown;
}

export interface ProjectRow extends ProjectEntry {
  org: string | null;
  org_name: string | null;
  role: Role | null;
}

export interface WorkspaceSummary {
  mode: Mode;
  user: { id: string; name: string; workspaceOwner: boolean };
  organizations: { id: string; name: string; role: Role | null; projects: number }[];
  projects: { total: number; standalone: number; in_organizations: number; by_status: Record<string, number>; cloned: number; not_cloned: number };
  approvals: { pending: number };
  spend_today_usd: number;
  stacks: { catalog: number };
}

// ---- Auth and account ----

export const auth = {
  status: () => api<AuthStatus>('/api/auth/status', { quiet401: true }),
  me: () => api<{ mode: Mode; user: Principal; phone?: boolean }>('/api/auth/me', { quiet401: true }),
  login: (email: string, password: string) => api<{ user: PublicUser }>('/api/auth/login', { method: 'POST', body: { email, password }, quiet401: true }),
  logout: () => api<{ ok: true }>('/api/auth/logout', { method: 'POST', quiet401: true }),
  setup: (body: { token: string; name: string; email: string; password: string }) =>
    api<{ user: PublicUser; workspaceOwner: true }>('/api/auth/setup', { method: 'POST', body, quiet401: true }),
  forgot: (email: string) => api<{ ok: true; message: string }>('/api/auth/forgot', { method: 'POST', body: { email }, quiet401: true }),
  reset: (resetToken: string, password: string) =>
    api<{ ok: true; email: string }>('/api/auth/reset', { method: 'POST', body: { token: resetToken, password }, quiet401: true }),
  invite: (inviteToken: string) =>
    api<{ email: string; org: string; orgName: string; role: Role; expiresAt: string }>('/api/auth/invite', { method: 'POST', body: { token: inviteToken }, quiet401: true }),
  join: (body: { token: string; name: string; password: string }) =>
    api<{ user: PublicUser; org: string; role: Role }>('/api/auth/join', { method: 'POST', body, quiet401: true }),
};

export const account = {
  profile: () => api<{ user: PublicUser; workspaceOwner: boolean }>('/api/me/profile'),
  updateProfile: (change: { name?: string; email?: string; avatar?: string }) => api<{ user: PublicUser }>('/api/me/profile', { method: 'PATCH', body: change }),
  changePassword: (current: string, password: string) => api<{ ok: true; message: string }>('/api/me/password', { method: 'POST', body: { current, password } }),
  sessions: () => api<{ sessions: SessionInfo[] }>('/api/me/sessions'),
  revokeSession: (id: string) => api<{ ok: true; signedOut: boolean }>(`/api/me/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  revokeOtherSessions: () => api<{ ok: true; message: string }>('/api/me/sessions', { method: 'DELETE' }),
};

export const org = {
  list: () => api<Company[]>('/api/companies'),
  members: (id: string) => api<{ org: string; canManage: boolean; roleTable: RoleRule[]; members: Member[] }>(`/api/companies/${encodeURIComponent(id)}/members`),
  setMember: (id: string, who: { email?: string; userId?: string }, role: Role) =>
    api<Member>(`/api/companies/${encodeURIComponent(id)}/members`, { method: 'POST', body: { ...who, role } }),
  removeMember: (id: string, userId: string) =>
    api<{ ok: true }>(`/api/companies/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
  invites: (id: string) => api<{ org: string; roles: Role[]; invites: Invite[] }>(`/api/companies/${encodeURIComponent(id)}/invites`),
  invite: (id: string, email: string, role: Role) =>
    api<{ invite: Invite; link: string }>(`/api/companies/${encodeURIComponent(id)}/invites`, { method: 'POST', body: { email, role } }),
  revokeInvite: (id: string, inviteId: string) =>
    api<{ ok: true }>(`/api/companies/${encodeURIComponent(id)}/invites/${encodeURIComponent(inviteId)}`, { method: 'DELETE' }),
  /** The workspace owner: a one-time reset link (30 minutes) for someone's account. */
  resetLink: (userId: string) => api<{ email: string; link: string; expiresAt: string }>(`/api/users/${encodeURIComponent(userId)}/reset-link`, { method: 'POST' }),
};

// ---- Linked laptops ----

/** This laptop's link to a server, as the local office shows it (never the token). */
export interface ServerLinkStatus {
  linked: boolean;
  state: 'unlinked' | 'linked' | 'revoked' | 'expired';
  server_url?: string;
  device_id?: string;
  device_name?: string;
  user?: { id: string; name: string };
  linked_at?: string;
  rotated_at?: string;
  rotate_after?: string;
  last_error?: string;
}

/** A linked laptop as the server's Devices list shows it. */
export interface DeviceInfo {
  id: string;
  user: { id: string; name: string };
  name: string;
  platform: string;
  deir_version: string;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
  revoked_at: string | null;
}

/** The laptop's sync with its server (GET /api/sync/status): what waits, what was refused, when it last went. */
export interface SyncStatus {
  linked: boolean;
  state: 'idle' | 'syncing' | 'retrying' | 'stopped';
  last_push_at?: string;
  last_pull_at?: string;
  last_error?: string;
  retry_at?: string;
  outbox: { pending: number; held: number; sent: number; rejected: { kind: string; project: { org: string | null; id: string } | null; reason: string }[] };
}

export const serverLink = {
  status: () => api<ServerLinkStatus>('/api/server-link'),
  sync: () => api<SyncStatus>('/api/sync/status'),
  link: (server_url: string, code: string) => api<ServerLinkStatus>('/api/server-link', { method: 'POST', body: { server_url, code } }),
  unlink: () => api<{ was_linked: boolean; told_server: boolean }>('/api/server-link', { method: 'DELETE' }),
};

export const devices = {
  list: () => api<{ devices: DeviceInfo[] }>('/api/devices'),
  linkCode: () => api<{ code: string; expires_at: string }>('/api/devices/link-codes', { method: 'POST', body: {} }),
  revoke: (id: string) => api<null>(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

/**
 * The server address rule of the laptop (packages/core/src/sync/link.ts): '' when fine, else the problem.
 * https anywhere; plain http only to this computer.
 */
export function serverUrlProblem(raw: string): 'server_url_invalid' | 'server_url_insecure' | '' {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return 'server_url_invalid';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'server_url_invalid';
  if (url.username || url.password || url.search || url.hash) return 'server_url_invalid';
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return 'server_url_insecure';
  return '';
}

/** The message for a server address problem. */
export function serverUrlMessage(problem: 'server_url_invalid' | 'server_url_insecure'): string {
  return ERROR_TEXT[problem]!();
}

export const workspace = {
  summary: () => api<WorkspaceSummary>('/api/workspace'),
  projects: () => api<{ projects: ProjectRow[] }>('/api/projects'),
};
