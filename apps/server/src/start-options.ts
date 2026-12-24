// What starting the server needs: its options, the running server's links, and the local-mode token kept in
// DEIR_HOME/office (so a browser that opened the link once stays in across restarts and rebuilds, by an
// HttpOnly cookie). startServer (server.ts) starts it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectUpdates } from './server-options.js';

/** How the server authenticates people: local (the per-run token) or server (accounts and sessions). */
export type OfficeMode = 'local' | 'server';

/** A fresh random token for one run (also used for the one-time setup link). */
export function newToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

/** A running office. */
export interface RunningOffice {
  mode: OfficeMode;
  /** The link for programs: http://127.0.0.1:<port>/ with the token in local mode, the root in server mode. */
  url: string;
  /**
   * Local mode: the link a person opens once per browser (deir.localhost, or the local domain, with the
   * token; the office then remembers the browser by a cookie). Browsers send *.localhost to this machine;
   * other programs may not resolve it, so they use `url`.
   */
  browserUrl?: string;
  /** Local mode: the link to bookmark (no token), once the browser opened `browserUrl` one time. */
  homeUrl?: string;
  /** The https link, when the office also serves https. */
  httpsUrl?: string;
  /** The per-run token (local mode); empty in server mode. */
  token: string;
  /** Server mode with no account yet: the one-time link that creates the owner account. */
  setupUrl?: string;
  port: number;
  close(): Promise<void>;
}

/** Options for startServer. */
export interface StartOptions {
  home: string;
  port?: number;
  /** Address to listen on. Local mode accepts only loopback addresses. */
  host?: string;
  mode?: OfficeMode;
  trustProxy?: boolean;
  allowedOrigins?: string[];
  pollMs?: number;
  /**
   * Folder of the built dashboard. Left out: apps/server/web-dist when it was built ("npm run build"),
   * else the placeholder pages. null: always the placeholder pages.
   */
  webDir?: string | null;
  /** Local mode: the host name of the links (deir.localhost by default; a domain set up with "deir service domain"). */
  publicHost?: string;
  /** Local mode: more host names to answer to (the local domain before its hosts entry exists). */
  extraHosts?: string[];
  /** Local mode: https origin served by a proxy in front of this office (https://deir.test). */
  publicOrigin?: string;
  /** Local mode: keep a new token per run instead of the one in DEIR_HOME/office/local-token. */
  freshToken?: boolean;
  /** Called after the dashboard changed a project's staff or flows. */
  onProjectChanged?: (root: string) => void;
  /** How a project's files are compared with this version of Deir, and brought up to date (the CLI renders them). */
  projectUpdates?: ProjectUpdates;
  /** Local mode: also serve https on this port with this key and certificate (made by "deir service domain"). */
  https?: { port: number; key: string; cert: string };
  /** Local mode: share with paired phones while "deir share --keep" is on (default true). */
  keepShare?: boolean;
  /** Local mode: what the kept share and the notifier report (the terminal of "deir office"). */
  log?: (line: string) => void;
}

/** The local-mode token kept in DEIR_HOME/office/local-token (made on first use, readable by this user only). */
export function localToken(home: string): string {
  const file = path.join(home, 'office', 'local-token');
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{32,}$/.test(t)) return t;
  } catch {
    // made below
  }
  const t = newToken();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${t}\n`, { mode: 0o600 });
  return t;
}
