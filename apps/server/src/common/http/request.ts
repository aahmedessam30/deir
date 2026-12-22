// What a route needs from a request: the person behind it (set by the shell), the address and origin as a
// reverse proxy may forward them, and the JSON body (read leniently, as the office always did).
import type { IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { errorBody } from '../errors/error.filter.js';
import type { Principal } from '@deir/core';

/** A request after the shell: the signed-in person (or the local owner). */
export interface DeirRequest extends IncomingMessage {
  principal?: Principal;
  /** Device routes: the linked laptop whose token the request carried. */
  device?: { id: string; user_id: string; name: string };
  /** The share listener: the paired phone whose cookie the request carried. */
  phone?: { id: string; name: string };
  body?: unknown;
}

/** The signed-in person (or, in local mode, the owner at this machine). */
export const User = createParamDecorator((_data: unknown, ctx: ExecutionContext): Principal => {
  const p = ctx.switchToHttp().getRequest<DeirRequest>().principal;
  if (!p) throw new Error('route has no principal: is it behind the shell?');
  return p;
});

/** The linked laptop behind a device route (set by the shell). */
export const Device = createParamDecorator((_data: unknown, ctx: ExecutionContext): { id: string; user_id: string; name: string } => {
  const d = ctx.switchToHttp().getRequest<DeirRequest>().device;
  if (!d) throw new Error('route has no device: is it a device route?');
  return d;
});

/** Header values a reverse proxy sets, read only when the office trusts its proxy. */
export function forwarded(req: IncomingMessage, trustProxy: boolean, name: string): string | undefined {
  if (!trustProxy) return undefined;
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim() || undefined;
}

export function isHttps(req: IncomingMessage, trustProxy: boolean): boolean {
  return (forwarded(req, trustProxy, 'x-forwarded-proto') ?? ((req.socket as TLSSocket).encrypted ? 'https' : 'http')) === 'https';
}

/** scheme://host of this office as the browser sees it. */
export function ownOrigin(req: IncomingMessage, trustProxy: boolean): string {
  const scheme = isHttps(req, trustProxy) ? 'https' : 'http';
  return `${scheme}://${forwarded(req, trustProxy, 'x-forwarded-host') ?? req.headers.host ?? ''}`;
}

export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  return forwarded(req, trustProxy, 'x-forwarded-for') ?? req.socket.remoteAddress ?? 'unknown';
}

/** The host name of the request (from the Host header), lower case, without the port. */
export function hostname(req: IncomingMessage): string {
  const host = (req.headers.host ?? '').toLowerCase();
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return '';
  }
}

const MAX_BODY = 1024 * 1024;

/** Express middleware: reads the body of a Nest route as JSON; a missing or broken body is {}. */
export function jsonBody(applies: (req: IncomingMessage) => boolean) {
  return (req: DeirRequest, res: import('node:http').ServerResponse, next: () => void): void => {
    if (!applies(req) || req.method === 'GET' || req.method === 'HEAD') {
      next();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        res.statusCode = 413;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(errorBody('body_too_large', 'request body too large')));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (res.writableEnded) return;
      try {
        req.body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
      } catch {
        req.body = {};
      }
      next();
    });
  };
}
