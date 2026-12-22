// The HTTP shell of the share listener ("deir share"), in place of the local one. It answers to the
// addresses it listens on only (no DNS rebinding), never takes the local token (header, ?token= or cookie),
// and admits a paired phone by its HttpOnly cookie on the phone routes only. Writes must come from the
// listener's own origin. The pairing route takes the one-time code in its body.
import type { ServerResponse } from 'node:http';
import { authenticatePhone, localPrincipal, ownerName, PhoneAuthError, readPreferences } from '@deir/core';
import type { ServerOptions } from '../../server-options.js';
import { getCookie } from '../../common/http/cookies.js';
import { clientIp, hostname, ownOrigin, type DeirRequest } from '../../common/http/request.js';
import { OPEN } from '../../common/http/routes.js';
import { refuse, SECURITY_HEADERS, type Admission } from '../../common/http/shell.js';
import { PAIR, PHONE } from './phone-routes.js';

export const PHONE_COOKIE = 'deir_phone';

const isWrite = (req: DeirRequest) => req.method !== 'GET' && req.method !== 'HEAD';

function hostAndOrigin(opts: ServerOptions, req: DeirRequest, res: ServerResponse): boolean {
  if (!opts.share?.hosts.includes(hostname(req))) {
    refuse(res, 403, 'host_not_allowed', 'host not allowed');
    return false;
  }
  if (isWrite(req) && String(req.headers.origin ?? '') !== ownOrigin(req, false)) {
    refuse(res, 403, 'cross_site_refused', 'cross-site request refused (Origin missing or not this office)');
    return false;
  }
  return true;
}

/** The share listener's admission: the Host, then (beyond "host") a paired phone's cookie. */
export function admitPhone(opts: ServerOptions, req: DeirRequest, res: ServerResponse, need: Admission): boolean {
  if (!hostAndOrigin(opts, req, res)) return false;
  if (need === 'host') return true;
  try {
    const phone = authenticatePhone(getCookie(req, PHONE_COOKIE) ?? '', clientIp(req, false), opts.home);
    req.phone = { id: phone.id, name: phone.name };
  } catch (e) {
    if (!(e instanceof PhoneAuthError)) throw e;
    refuse(res, 403, e.code, e.message);
    return false;
  }
  req.principal = localPrincipal(ownerName(opts.home).name, readPreferences(opts.home).avatar_color);
  return true;
}

/** Express middleware for the share listener, for every request the pages did not answer. */
export function phoneShell(opts: ServerOptions, req: DeirRequest, res: ServerResponse, next: () => void): void {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  if (OPEN.has(req.method, req.url)) {
    next();
    return;
  }
  if (PAIR.has(req.method, req.url)) {
    if (hostAndOrigin(opts, req, res)) next();
    return;
  }
  if (!PHONE.has(req.method, req.url)) {
    refuse(res, 403, 'phone_not_allowed', 'not available from a phone; use the dashboard on the computer');
    return;
  }
  if (admitPhone(opts, req, res, 'private')) next();
}
