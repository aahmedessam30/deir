// The local-mode token, without the DOM: pure functions so node:test can check them (see
// apps/web/test). The browser glue lives in api.ts.
//
// Local mode: "deir office" prints a link with ?token=<per-run token>. The app reads it once, keeps it in
// sessionStorage (this tab only, gone when the tab closes), removes it from the address bar, and sends it
// as the x-deir-token header (or ?token= on the EventSource URL, which cannot carry headers).
//
// Server mode: no token; the session cookie (HttpOnly, SameSite=Strict) goes with same-origin requests.
// Three server-mode pages carry a token of their own in ?token=: /setup (the one-time setup token),
// /reset (the password reset token) and /join (an invite). Those are never taken as the local token.

/** The sessionStorage key of the local-mode token. */
export const TOKEN_KEY = 'deir.token';

/** The header the office reads the local-mode token from. */
export const TOKEN_HEADER = 'x-deir-token';

/** Paths whose ?token= belongs to the page itself, not to local mode. */
export const PAGE_TOKEN_PATHS: readonly string[] = ['/setup', '/reset', '/join'];

/** The part of Storage this module needs. */
export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Does ?token= on this path belong to the page (setup, reset or join) rather than to local mode? */
export function isPageTokenPath(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '') || '/';
  return PAGE_TOKEN_PATHS.includes(p);
}

/** The value of ?token= in a query string ("?a=1&token=x" or "a=1&token=x"), or "" when absent. */
export function tokenFromSearch(search: string): string {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('token')?.trim() ?? '';
}

/** The query string without its token parameter ("" when nothing is left, else starting with "?"). */
export function searchWithoutToken(search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  params.delete('token');
  const rest = params.toString();
  return rest ? `?${rest}` : '';
}

/** What capturing the token from a location decided. */
export interface Capture {
  /** The token to use from now on ("" when there is none). */
  token: string;
  /** The search string to put in the address bar instead, when the token must be removed from it; null to leave it. */
  replaceSearch: string | null;
}

/**
 * Take the local-mode token from the address bar, if any, into storage. A token in the URL wins over a
 * stored one (a new run of the office prints a new link). On /setup and /reset the URL's token is the
 * page's own and is left alone.
 */
export function captureToken(loc: { pathname: string; search: string }, storage: TokenStorage | null): Capture {
  const stored = safeGet(storage);
  if (isPageTokenPath(loc.pathname)) return { token: stored, replaceSearch: null };
  const fromUrl = tokenFromSearch(loc.search);
  if (!fromUrl) return { token: stored, replaceSearch: null };
  safeSet(storage, fromUrl);
  return { token: fromUrl, replaceSearch: searchWithoutToken(loc.search) };
}

/** Headers for one API request: the token (when there is one) and JSON content type (when there is a body). */
export function requestHeaders(token: string, hasBody: boolean): Record<string, string> {
  return { accept: 'application/json', ...(hasBody ? { 'content-type': 'application/json' } : {}), ...(token ? { [TOKEN_HEADER]: token } : {}) };
}

/** A same-origin URL with ?token= added (for EventSource, which cannot send headers). */
export function withTokenParam(path: string, token: string): string {
  if (!token) return path;
  return `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

/** Forget the stored token (a 403 "wrong token" means it belongs to an earlier run). */
export function forgetToken(storage: TokenStorage | null): void {
  try {
    storage?.removeItem(TOKEN_KEY);
  } catch {
    // storage may be disabled; nothing to forget then
  }
}

function safeGet(storage: TokenStorage | null): string {
  try {
    return storage?.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

function safeSet(storage: TokenStorage | null, token: string): void {
  try {
    storage?.setItem(TOKEN_KEY, token);
  } catch {
    // storage may be disabled (private mode); the token then lives in memory for this page only
  }
}
