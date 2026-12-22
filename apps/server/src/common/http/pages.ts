// The dashboard's pages and files. When the dashboard is built (apps/web -> apps/server/web-dist), every page
// route answers with the single-page app's index.html, and its files are served from /assets/. Both need
// no token or session, as they are public code and hold no data; the local Host check still applies. In
// server mode the other pages need a session, and send to /login (or /setup) without one. Without a build,
// the placeholder pages in public/ are served instead.
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasUsers } from '@deir/core';
import type { ServerOptions } from '../../server-options.js';
import type { DeirRequest } from './request.js';
import { admit, refuse, SECURITY_HEADERS } from './shell.js';

/**
 * The dashboard's Content-Security-Policy: its own scripts, styles, fonts and API only. No inline
 * scripts (Vite emits none), no framing, no plugins, forms post to this office only.
 */
export const SPA_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const ASSET_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * Files of the build served from the site's root rather than /assets/: the web app manifest, and the service
 * worker, which must sit at the root to look after every page.
 */
const ROOT_FILES = new Set(['/manifest.webmanifest', '/sw.js']);

/** The built dashboard in apps/server/web-dist, or null when it is not built. */
export function defaultWebDir(): string | null {
  const dir = fileURLToPath(new URL('../../../web-dist/', import.meta.url));
  return fs.existsSync(`${dir}index.html`) ? dir : null;
}

/** The built dashboard: its folder and its index.html (read once). */
interface Spa {
  assets: string;
  index: string;
}

function loadSpa(dir: string | null | undefined): Spa | null {
  if (!dir) return null;
  try {
    const root = path.resolve(dir);
    return { assets: path.join(root, 'assets'), index: fs.readFileSync(path.join(root, 'index.html'), 'utf8') };
  } catch {
    return null;
  }
}

/** A file under assets/, or null. Names are plain (letters, digits, dot, dash, underscore, slash); no "..". */
function readAsset(spa: Spa, rel: string): { body: Buffer; type: string } | null {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(rel) || rel.split('/').includes('..')) return null;
  const file = path.join(spa.assets, ...rel.split('/'));
  if (!file.startsWith(spa.assets + path.sep)) return null;
  try {
    if (!fs.statSync(file).isFile()) return null;
    return { body: fs.readFileSync(file), type: ASSET_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream' };
  } catch {
    return null;
  }
}

/** A placeholder page of public/. */
function placeholder(name: string): string {
  return fs.readFileSync(new URL(`../../../public/${name}`, import.meta.url), 'utf8');
}

/** The pages the server has without a dashboard build: the screen behind each path. */
const PLACEHOLDERS: Record<string, string> = { '/': 'index.html', '/team': 'team.html', '/profile': 'profile.html' };
/** Server mode: pages that work before signing in. */
const SIGN_IN_PAGES: Record<string, string> = { '/login': 'login.html', '/forgot': 'forgot.html', '/reset': 'reset.html', '/join': 'join.html' };

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.statusCode = status;
  res.setHeader('content-type', type);
  res.end(body);
}

const notFound = (res: ServerResponse) => refuse(res, 404, 'not_found', 'not found');

/** Express middleware: answers every GET or HEAD outside /api/ (pages and /assets/); the rest goes on. */
export function pages(opts: ServerOptions, webDir: string | null | undefined) {
  const spa = loadSpa(webDir);
  /** A page: the dashboard's index.html (its router shows the screen), or the placeholder page. */
  const html = (res: ServerResponse, name: string) => {
    if (!spa) return send(res, 200, 'text/html; charset=UTF-8', placeholder(name));
    res.setHeader('content-security-policy', SPA_CSP);
    // Read on each page load, so a rebuilt dashboard ("npm run build") shows on the next refresh, with no restart.
    let index = spa.index;
    try {
      index = fs.readFileSync(path.join(path.dirname(spa.assets), 'index.html'), 'utf8');
    } catch {
      // keep the copy read at start
    }
    send(res, 200, 'text/html; charset=UTF-8', index);
  };
  const asset = (res: ServerResponse, p: string) => {
    const file = spa ? readAsset(spa, p.slice('/assets/'.length)) : null;
    if (!file) return notFound(res);
    send(res, 200, file.type, file.body);
  };

  return (req: DeirRequest, res: ServerResponse, next: () => void): void => {
    const p = (req.url ?? '/').split('?')[0] ?? '/';
    if ((req.method !== 'GET' && req.method !== 'HEAD') || p === '/api' || p.startsWith('/api/')) {
      next();
      return;
    }
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const isAsset = p === '/assets' || p.startsWith('/assets/');
    if (spa && ROOT_FILES.has(p)) {
      if (!admit(opts, req, res, 'host')) return;
      const file = readAsset({ ...spa, assets: path.dirname(spa.assets) }, p.slice(1));
      return file ? send(res, 200, file.type, file.body) : notFound(res);
    }
    if (spa && (isAsset || opts.mode === 'local')) {
      if (!admit(opts, req, res, 'host')) return;
      if (isAsset) return asset(res, p);
      return html(res, 'index.html');
    }
    if (opts.mode === 'server') {
      const signIn = SIGN_IN_PAGES[p];
      if (signIn) return html(res, signIn);
      if (p === '/setup') {
        if (!hasUsers(opts.home)) return html(res, 'setup.html');
        res.statusCode = 302;
        res.setHeader('location', '/login');
        res.end();
        return;
      }
    }
    if (!admit(opts, req, res, 'private')) return;
    const known = PLACEHOLDERS[p];
    if (known) return html(res, known);
    if (spa && !isAsset) return html(res, 'index.html');
    notFound(res);
  };
}
