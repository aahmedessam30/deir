// The HTTP shell: the rules every API request passes before any route runs.
//
// Every answer: no caching, no sniffing, no framing, no Referer (local links carry the token).
// local mode: a local Host header only (this also stops DNS rebinding), then the per-run token: the
//   x-deir-token header, or on reads the ?token= of the start link, or the HttpOnly cookie the first visit
//   set; a write by cookie must come from this office's own origin. The person is the workspace owner.
// server mode: every write must come from this office's origin (or an allowed one); then a live session
//   cookie, except on the few routes that work before signing in.
// device routes (server mode): a linked laptop's device token (Authorization: Bearer deir_dt_...), never a
//   session cookie, no Origin check. A device token on any other route is refused, so a stolen one cannot
//   reach the dashboard's data. The link-code route takes the code in its body (no session, no Origin).
// share listener ("deir share"): paired phones only, on the phone routes (modules/share/phone-shell.ts).
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { authenticateDevice, DEVICE_TOKEN_PREFIX, DeviceAuthError, hasUsers, localPrincipal, ownerName, principalFor, readPreferences, sessionUser } from '@deir/core';
import type { ServerOptions } from '../../server-options.js';
import { errorBody } from '../errors/error.filter.js';
import { getCookie, setCookie } from './cookies.js';
import { clientIp, hostname, ownOrigin, isHttps, type DeirRequest } from './request.js';
import { DEVICE, LINK_CODE, OPEN, PUBLIC } from './routes.js';
import { admitPhone, phoneShell } from '../../modules/share/phone-shell.js';

export const LOCAL_COOKIE = 'deir_local';
export const SESSION_COOKIE = 'deir_session';
const LOCAL_COOKIE_DAYS = 365;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export const SECURITY_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
};

export function tokenMatches(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Answers an error before any route runs, in the shape the filter uses. */
export function refuse(res: ServerResponse, status: number, code: string, message: string): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(errorBody(code, message)));
}

function query(req: IncomingMessage, name: string): string {
  return new URL(req.url ?? '/', 'http://x').searchParams.get(name) ?? '';
}

const isWrite = (req: IncomingMessage) => req.method !== 'GET' && req.method !== 'HEAD';

/**
 * How much a request needs. "host": local mode, a local Host only (the dashboard's pages and files, which
 * hold no data); server mode, nothing. "public": local mode, the token; server mode, no session (the sign-in
 * routes). "private": the token, or a live session.
 */
export type Admission = 'host' | 'public' | 'private';

/**
 * Checks a request as its admission says, and sets req.principal when it names a person. True: go on.
 * False: the request was answered (refused, or redirected to the login page).
 */
export function admit(opts: ServerOptions, req: DeirRequest, res: ServerResponse, need: Admission): boolean {
  // The share listener ("deir share") admits paired phones only.
  if (opts.share) return admitPhone(opts, req, res, need);
  const origin = String(req.headers.origin ?? '');
  if (opts.mode === 'local') {
    const host = hostname(req);
    const known = LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || opts.localHosts.some((h) => h.toLowerCase() === host);
    if (!known) {
      refuse(res, 403, 'host_not_allowed', 'host not allowed');
      return false;
    }
    if (need === 'host') return true;
    const headerToken = String(req.headers['x-deir-token'] ?? '');
    // Reads may carry the token in the URL (the start link, EventSource); writes need the header.
    const given = req.method === 'GET' ? headerToken || query(req, 'token') : headerToken;
    const cookie = getCookie(req, LOCAL_COOKIE) ?? '';
    const byCookie = !tokenMatches(given, opts.token) && tokenMatches(cookie, opts.token);
    if (byCookie && isWrite(req) && origin !== ownOrigin(req, opts.trustProxy)) {
      refuse(res, 403, 'cross_site_refused', 'cross-site request refused (Origin missing or not this office)');
      return false;
    }
    if (!tokenMatches(given, opts.token) && !byCookie) {
      refuse(res, 403, 'token_required', 'missing or wrong token: open the link "deir office" prints (once per browser)');
      return false;
    }
    if (!byCookie && cookie !== opts.token) setCookie(res, LOCAL_COOKIE, opts.token, { maxAge: LOCAL_COOKIE_DAYS * 86400, secure: isHttps(req, opts.trustProxy) });
    req.principal = localPrincipal(ownerName(opts.home).name, readPreferences(opts.home).avatar_color);
    return true;
  }
  // CSRF: the cookie is SameSite=Strict, and every state-changing request must come from our own origin.
  if (isWrite(req)) {
    const allowed = origin !== '' && (origin === ownOrigin(req, opts.trustProxy) || opts.allowedOrigins.includes(origin));
    if (!allowed) {
      refuse(res, 403, 'cross_site_refused', 'cross-site request refused (Origin missing or not this office)');
      return false;
    }
  }
  if (need !== 'private') return true;
  const user = sessionUser(getCookie(req, SESSION_COOKIE) ?? '', opts.home);
  const principal = user ? principalFor(user.id, opts.home) : null;
  if (!principal) {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (req.method === 'GET' && !path.startsWith('/api/')) {
      res.statusCode = 302;
      res.setHeader('location', hasUsers(opts.home) ? '/login' : '/setup');
      res.end();
      return false;
    }
    refuse(res, 401, 'not_signed_in', 'login required');
    return false;
  }
  req.principal = principal;
  return true;
}

/** The bearer token of a request, or ''. */
function bearer(req: IncomingMessage): string {
  return /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization ?? ''))?.[1] ?? '';
}

/**
 * A device route: server mode only; a live device token and no session cookie. Sets req.device and, for
 * the user's memberships, req.principal. True: go on.
 */
function admitDevice(opts: ServerOptions, req: DeirRequest, res: ServerResponse): boolean {
  if (opts.mode !== 'server') {
    refuse(res, 409, 'server_mode_only', 'linked laptops talk to a Deir server in server mode; this office runs in local mode');
    return false;
  }
  if (getCookie(req, SESSION_COOKIE) !== undefined) {
    refuse(res, 401, 'device_token_required', 'this route takes a device token, not a session cookie');
    return false;
  }
  const token = bearer(req);
  if (!token) {
    refuse(res, 401, 'device_token_required', 'missing device token (Authorization: Bearer deir_dt_...)');
    return false;
  }
  try {
    const device = authenticateDevice(token, clientIp(req, opts.trustProxy), opts.home);
    const principal = principalFor(device.user_id, opts.home);
    if (!principal) throw new DeviceAuthError('device_token_invalid');
    req.device = device;
    req.principal = principal;
    return true;
  } catch (e) {
    if (!(e instanceof DeviceAuthError)) throw e;
    refuse(res, 401, e.code, e.message);
    return false;
  }
}

/** Express middleware: the shell, for every request the pages did not answer. */
export function shell(opts: ServerOptions) {
  return (req: DeirRequest, res: ServerResponse, next: () => void): void => {
    if (opts.share) return phoneShell(opts, req, res, next);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (DEVICE.has(req.method, req.url)) {
      if (admitDevice(opts, req, res)) next();
      return;
    }
    // A device token reaches the sync routes only: refused here even where a session would be enough.
    if (bearer(req).startsWith(DEVICE_TOKEN_PREFIX)) {
      refuse(res, 403, 'device_token_not_allowed', 'a device token reaches only the sync routes');
      return;
    }
    if (LINK_CODE.has(req.method, req.url)) {
      if (opts.mode !== 'server') refuse(res, 409, 'server_mode_only', 'linking a laptop needs a Deir server in server mode; this office runs in local mode');
      else next();
      return;
    }
    if (OPEN.has(req.method, req.url)) {
      next();
      return;
    }
    if (admit(opts, req, res, PUBLIC.has(req.method, req.url) ? 'public' : 'private')) next();
  };
}
