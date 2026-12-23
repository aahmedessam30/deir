// The Deir server: a NestJS app on SQLite. The pages and the dashboard's files come first (pages.ts), then
// the shell (headers, Host, token or session, Origin) and the JSON body, then the routes. `deir office` and
// the background service start it with startServer.
import 'reflect-metadata';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import type { INestApplication } from '@nestjs/common';
import { Database, hasUsers, homeDb, type Fetcher, type Mailer, type PullRequestOpener } from '@deir/core';
import { AppModule } from './app.module.js';
import { ErrorFilter } from './common/errors/error.filter.js';
import { jsonBody } from './common/http/request.js';
import { defaultWebDir, pages } from './common/http/pages.js';
import { shell } from './common/http/shell.js';
import { startLinkRotation } from './modules/devices/link-rotation.js';
import { startPushNotifier } from './modules/push/push-notifier.js';
import { vapidKeys } from './modules/push/push-store.js';
import type { PushFetch } from './modules/push/web-push.js';
import { startHeartbeat } from './modules/sync/heartbeat.js';
import { startSyncRunner } from './modules/sync/sync.runner.js';
import type { ServerOptions, ShareListenerOptions, ProjectUpdates } from './server-options.js';
import { localToken, newToken, type OfficeMode, type RunningOffice, type StartOptions } from './start-options.js';

/** Options of createServerApp. */
export interface ServerAppOptions {
  home: string;
  /** local (default) or server. */
  mode?: OfficeMode;
  /** The per-run token; required in local mode, unused in server mode. */
  token?: string;
  /** Server mode: the one-time token of the setup link, while no account exists. */
  setupToken?: string;
  /** Server mode: trust X-Forwarded-Proto, -Host and -For from a reverse proxy in front of the server. */
  trustProxy?: boolean;
  /** Server mode: more origins accepted on writes (the request's own origin always is). */
  allowedOrigins?: string[];
  /** Server mode: failed logins allowed per address and email within the window. */
  loginLimit?: { max: number; windowMs: number };
  /** How often the event stream looks for new events, in ms. */
  pollMs?: number;
  /** Server mode: sends password reset links for "forgot password" (default: delivers nothing). */
  mailer?: Mailer;
  /** Folder of the built dashboard (index.html and assets/); left out or null: the placeholder pages. */
  webDir?: string | null;
  /** Local mode: more host names to answer to (names under .localhost always are). */
  localHosts?: string[];
  /** Called after the dashboard changed a project's staff or flows, to render its agents again. */
  onProjectChanged?: (root: string) => void;
  /** How a project's files are compared with this version of Deir, and brought up to date (the CLI renders them). */
  projectUpdates?: ProjectUpdates;
  /** Server mode: how push notifications are posted (default: fetch). */
  pushFetch?: PushFetch;
  /** How the dashboard's skill install fetches a source (tests pass their own; default git). */
  skillsFetch?: Fetcher;
  /** How a skill install on a branch opens its pull request (tests pass their own; default "gh pr create"). */
  openPullRequest?: PullRequestOpener;
  /** The AI tools of this computer: where they are looked for, and how one is run (tests pass their own). */
  ai?: ServerOptions['ai'];
  /** The database file; ':memory:' in tests. Default: DEIR_HOME/deir.db. */
  database?: string;
  /** The share listener ("deir share"): paired phones only, on these addresses. */
  share?: ShareListenerOptions;
}

/** A built server app, not listening: `handler` serves HTTP requests. */
export interface ServerApp {
  handler: http.RequestListener;
  db: Database;
  close(): Promise<void>;
}

/** Builds the Nest app. */
export async function createServerApp(opts: ServerAppOptions): Promise<ServerApp> {
  const mode: OfficeMode = opts.mode ?? 'local';
  // The DEIR_HOME database, shared with the stores the routes call; a test may pass its own.
  const own = opts.database !== undefined;
  const db = own ? new Database(opts.database!) : homeDb(opts.home);
  let app: INestApplication | undefined;
  try {
    if (mode === 'local' && (opts.token ?? '').length < 16) throw new Error('local mode needs a per-run token');
    const options: ServerOptions = {
      home: opts.home,
      mode,
      token: opts.token ?? '',
      trustProxy: opts.trustProxy ?? false,
      allowedOrigins: opts.allowedOrigins ?? [],
      localHosts: opts.localHosts ?? [],
      pollMs: opts.pollMs ?? 1000,
      ...(opts.mailer ? { mailer: opts.mailer } : {}),
      ...(opts.setupToken ? { setupToken: opts.setupToken } : {}),
      ...(opts.loginLimit ? { loginLimit: opts.loginLimit } : {}),
      ...(opts.onProjectChanged ? { onProjectChanged: opts.onProjectChanged } : {}),
    ...(opts.projectUpdates ? { projectUpdates: opts.projectUpdates } : {}),
      ...(opts.projectUpdates ? { projectUpdates: opts.projectUpdates } : {}),
      ...(opts.pushFetch ? { pushFetch: opts.pushFetch } : {}),
      ...(opts.share ? { share: opts.share } : {}),
      ...(opts.skillsFetch ? { skillsFetch: opts.skillsFetch } : {}),
      ...(opts.ai ? { ai: opts.ai } : {}),
      ...(opts.openPullRequest ? { openPullRequest: opts.openPullRequest } : {}),
    };
    app = await NestFactory.create(AppModule.forRoot(options, db), new ExpressAdapter(), { bodyParser: false, logger: false, abortOnError: false });
    app.useGlobalFilters(new ErrorFilter());
    (app.getHttpAdapter().getInstance() as { disable(name: string): void }).disable('x-powered-by');
    // Registered before init, so they run before Nest's router: the pages answer every GET outside /api/;
    // the rest passes the shell (headers, Host, token or session, Origin) and gets its JSON body.
    app.use(pages(options, opts.webDir));
    app.use(shell(options));
    app.use(jsonBody(() => true));
    await app.init();
  } catch (e) {
    await app?.close();
    if (own) db.close();
    throw e;
  }
  const nest = app;
  return {
    handler: nest.getHttpAdapter().getInstance() as http.RequestListener,
    db,
    close: async () => {
      await nest.close();
      if (own) db.close();
    },
  };
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function urlHost(host: string): string {
  if (host === '0.0.0.0' || host === '::') return 'localhost';
  return host.includes(':') ? `[${host}]` : host;
}

/** Serves the server (port 0 picks a free port). Resolves once it listens. */
export async function startServer(opts: StartOptions): Promise<RunningOffice> {
  const mode: OfficeMode = opts.mode ?? 'local';
  const host = opts.host ?? '127.0.0.1';
  if (mode === 'local' && !LOOPBACK.has(host)) {
    throw new Error(`local mode listens on this machine only (127.0.0.1); use --mode server to listen on ${host}`);
  }
  const token = mode === 'local' ? (opts.freshToken ? newToken() : localToken(opts.home)) : '';
  const publicHost = opts.publicHost ?? 'deir.localhost';
  const setupToken = mode === 'server' && !hasUsers(opts.home) ? newToken() : undefined;
  const app = await createServerApp({
    home: opts.home,
    mode,
    ...(token ? { token } : {}),
    ...(setupToken ? { setupToken } : {}),
    ...(opts.trustProxy ? { trustProxy: true } : {}),
    ...(opts.allowedOrigins?.length ? { allowedOrigins: opts.allowedOrigins } : {}),
    ...(opts.pollMs ? { pollMs: opts.pollMs } : {}),
    webDir: opts.webDir === undefined ? defaultWebDir() : opts.webDir,
    ...(mode === 'local' ? { localHosts: [publicHost, ...(opts.extraHosts ?? [])] } : {}),
    ...(opts.onProjectChanged ? { onProjectChanged: opts.onProjectChanged } : {}),
  });
  const listen = (secure: boolean, p: number) =>
    new Promise<{ port: number; close: () => Promise<void> }>((resolve, reject) => {
      const server =
        secure && opts.https
          ? https.createServer({ key: fs.readFileSync(opts.https.key), cert: fs.readFileSync(opts.https.cert) }, app.handler)
          : http.createServer(app.handler);
      server.once('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE') {
          reject(new Error(`port ${p} on ${host} is already in use: another office (or another program) runs there. Stop it, or use another port: deir office --port <n> (or DEIR_OFFICE_PORT${secure ? '; for https: deir service domain --https-port <n>' : ''}). "deir service status" shows the background office.`));
        } else reject(e);
      });
      server.listen(p, host, () =>
        resolve({
          port: (server.address() as AddressInfo).port,
          close: () =>
            new Promise<void>((done) => {
              server.close(() => done());
              server.closeAllConnections();
            }),
        }),
      );
    });
  let plain: { port: number; close: () => Promise<void> };
  let secure: { port: number; close: () => Promise<void> } | null = null;
  try {
    plain = await listen(false, opts.port ?? 4417);
    if (mode === 'local' && opts.https) {
      try {
        secure = await listen(true, opts.https.port);
      } catch (e) {
        await plain.close();
        throw e;
      }
    }
  } catch (e) {
    await app.close();
    throw e;
  }
  // A linked laptop renews its device token while the service runs.
  const stopRotation = mode === 'local' ? startLinkRotation(opts.home) : () => undefined;
  // Server mode: the VAPID keys exist from the first start. Both modes: new approvals and blocks go out as push
  // notifications (local mode: to the paired phones that turned them on).
  if (mode === 'server') vapidKeys(opts.home);
  const stopPush = startPushNotifier(opts.home, { mode });
  // Local mode: "deir share --keep" shares with paired phones whenever the office runs.
  const stopKeeper =
    mode === 'local' && opts.keepShare !== false
      ? (await import('./modules/share/share-keeper.js')).startShareKeeper(opts.home, { ...(opts.webDir !== undefined ? { webDir: opts.webDir } : {}), ...(opts.projectUpdates ? { projectUpdates: opts.projectUpdates } : {}), ...(opts.log ? { log: opts.log } : {}) })
      : async () => undefined;
  // A linked laptop sends its changes up and takes the server's decisions while the service runs.
  const stopSync = mode === 'local' ? startSyncRunner(opts.home) : () => undefined;
  // A linked laptop tells the server once a minute that it is online.
  const stopHeartbeat = mode === 'local' ? startHeartbeat(opts.home) : () => undefined;
  const base = mode === 'local' ? `http://127.0.0.1:${plain.port}` : `http://${urlHost(host)}:${plain.port}`;
  const httpsUrl = secure ? `https://${publicHost}${secure.port === 443 ? '' : `:${secure.port}`}/` : undefined;
  const homeUrl = httpsUrl ?? (opts.publicOrigin ? `${opts.publicOrigin}/` : `http://deir.localhost:${plain.port}/`);
  return {
    mode,
    url: mode === 'local' ? `${base}/?token=${token}` : `${base}/`,
    ...(mode === 'local' ? { homeUrl, browserUrl: `${homeUrl}?token=${token}` } : {}),
    ...(httpsUrl ? { httpsUrl } : {}),
    token,
    ...(setupToken ? { setupUrl: `${base}/setup?token=${setupToken}` } : {}),
    port: plain.port,
    close: async () => {
      stopRotation();
      stopPush();
      stopSync();
      stopHeartbeat();
      await stopKeeper();
      await Promise.all([plain.close(), secure?.close()]);
      await app.close();
    },
  };
}
