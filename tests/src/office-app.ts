// The office as the tests reach it: the real server app (Nest, with the routes not moved yet behind it),
// listening on a free loopback port. request() takes the URL the dashboard would use (http://127.0.0.1/...,
// http://deir.localhost/...) and sends it with that Host header, so the Host and Origin checks see what a
// browser sends. It answers with a web Response, streams included (the event stream).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { createServerApp, type ServerAppOptions } from '@deir/server';

export interface OfficeTestApp {
  request(input: string, init?: RequestInit): Promise<Response>;
}

/** The office app with these options; it starts on the first request. */
export function officeApp(opts: ServerAppOptions): OfficeTestApp {
  let ready: Promise<number> | undefined;
  const start = async (): Promise<number> => {
    const app = await createServerApp(opts);
    const server = http.createServer(app.handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    server.unref();
    return (server.address() as AddressInfo).port;
  };
  return {
    async request(input, init = {}) {
      ready ??= start();
      const port = await ready;
      const url = new URL(input, 'http://127.0.0.1');
      const headers: Record<string, string> = { host: url.host };
      new Headers(init.headers).forEach((v, k) => {
        headers[k] = v;
      });
      const body = init.body == null ? undefined : typeof init.body === 'string' ? init.body : Buffer.from(await new Response(init.body).arrayBuffer());
      if (body !== undefined && headers['content-length'] === undefined) headers['content-length'] = String(Buffer.byteLength(body));
      return new Promise<Response>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method: init.method ?? 'GET', path: url.pathname + url.search, headers, agent: false }, (res) => {
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) v.forEach((x) => out.append(k, x));
            else if (v !== undefined) out.set(k, v);
          }
          const status = res.statusCode ?? 500;
          const noBody = status === 204 || status === 304 || (init.method ?? 'GET') === 'HEAD';
          if (noBody) res.resume();
          resolve(new Response(noBody ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers: out }));
        });
        req.on('error', reject);
        if (init.signal) init.signal.addEventListener('abort', () => req.destroy(), { once: true });
        req.end(body);
      });
    },
  };
}
