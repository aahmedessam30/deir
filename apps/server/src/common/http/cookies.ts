// Cookies as the office sets them: HttpOnly, SameSite=Strict, Secure behind https, path /.
import type { IncomingMessage, ServerResponse } from 'node:http';

/** The value of one cookie of the request, or undefined. */
export function getCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== name) continue;
    const raw = part.slice(i + 1).trim().replace(/^"(.*)"$/, '$1');
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

function append(res: ServerResponse, line: string): void {
  const prev = res.getHeader('set-cookie');
  const list = prev === undefined ? [] : Array.isArray(prev) ? prev.map(String) : [String(prev)];
  res.setHeader('set-cookie', [...list, line]);
}

/** Set an HttpOnly, SameSite=Strict cookie on path /. */
export function setCookie(res: ServerResponse, name: string, value: string, opts: { maxAge: number; secure: boolean }): void {
  append(res, `${name}=${encodeURIComponent(value)}; Max-Age=${opts.maxAge}; Path=/; HttpOnly${opts.secure ? '; Secure' : ''}; SameSite=Strict`);
}

/** Remove a cookie. */
export function deleteCookie(res: ServerResponse, name: string, opts: { secure: boolean }): void {
  append(res, `${name}=; Max-Age=0; Path=/${opts.secure ? '; Secure' : ''}`);
}
