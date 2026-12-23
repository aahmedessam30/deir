// The share listener: the same office (same DEIR_HOME and database), served over https on the given network
// addresses only, for paired phones. "deir share" starts it and closes it; nothing else listens beyond
// 127.0.0.1. Its token is a throwaway: the phone shell never takes a local token.
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { createServerApp } from '../../server.js';
import { defaultWebDir } from '../../common/http/pages.js';
import { newToken } from '../../start-options.js';
import type { ProjectUpdates, ShareListenerOptions } from '../../server-options.js';
import type { PushFetch } from '../push/web-push.js';

/** One address to listen on, with the certificate it serves. */
export interface ShareBind {
  /** The address listened on (never 0.0.0.0 or ::). */
  address: string;
  /** The name the links use for it, when not the address (a Tailscale name with its own certificate). */
  host?: string;
  /** PEM files of the certificate. */
  cert: string;
  key: string;
}

export interface ShareListenerStart {
  home: string;
  binds: ShareBind[];
  port: number;
  onPair?: ShareListenerOptions['onPair'];
  webDir?: string | null;
  /** How the phone's Home counts the projects an update would change (it cannot run one). */
  projectUpdates?: ProjectUpdates;
  pollMs?: number;
  /** How a phone's test notification is posted (tests pass their own). */
  pushFetch?: PushFetch;
}

export interface RunningShare {
  port: number;
  hosts: string[];
  close(): Promise<void>;
}

const ANY = new Set(['0.0.0.0', '::', '']);

export async function startShareListener(opts: ShareListenerStart): Promise<RunningShare> {
  if (!opts.binds.length) throw new Error('no address to share on');
  if (opts.binds.some((b) => ANY.has(b.address))) throw new Error('the share listens on given addresses only, never on every address');
  const hosts = [...new Set(opts.binds.map((b) => (b.host ?? b.address).toLowerCase()))];
  const app = await createServerApp({
    home: opts.home,
    mode: 'local',
    token: newToken(),
    webDir: opts.webDir === undefined ? defaultWebDir() : opts.webDir,
    share: { hosts, ...(opts.onPair ? { onPair: opts.onPair } : {}) },
    ...(opts.projectUpdates ? { projectUpdates: opts.projectUpdates } : {}),
    ...(opts.pollMs ? { pollMs: opts.pollMs } : {}),
    ...(opts.pushFetch ? { pushFetch: opts.pushFetch } : {}),
  });
  const servers: https.Server[] = [];
  let port = opts.port;
  const closeAll = async () => {
    await Promise.all(
      servers.map(
        (s) =>
          new Promise<void>((done) => {
            s.close(() => done());
            s.closeAllConnections();
          }),
      ),
    );
  };
  try {
    for (const bind of opts.binds) {
      const host = bind.address;
      const server = https.createServer({ key: fs.readFileSync(bind.key), cert: fs.readFileSync(bind.cert) }, app.handler);
      await new Promise<void>((resolve, reject) => {
        server.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new Error(`port ${port} on ${host} is already in use: use another one with deir share --port <n>`) : e));
        server.listen(port, host, () => resolve());
      });
      servers.push(server);
      // Port 0 picks a free port on the first address; the others use the same one.
      port = (server.address() as AddressInfo).port;
    }
  } catch (e) {
    await closeAll();
    await app.close();
    throw e;
  }
  return {
    port,
    hosts,
    close: async () => {
      await closeAll();
      await app.close();
    },
  };
}
