// The share listener: the same office (same DEIR_HOME and database), served over https on the given network
// addresses only, for paired phones. "deir share" starts it and closes it; nothing else listens beyond
// 127.0.0.1. Its token is a throwaway: the phone shell never takes a local token.
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { createServerApp } from '../../server.js';
import { defaultWebDir } from '../../common/http/pages.js';
import { newToken } from '../../start-options.js';
import type { ShareListenerOptions } from '../../server-options.js';

export interface ShareListenerStart {
  home: string;
  /** The addresses to listen on (never 0.0.0.0 or ::). */
  hosts: string[];
  port: number;
  /** PEM files of the certificate for the addresses. */
  cert: string;
  key: string;
  onPair?: ShareListenerOptions['onPair'];
  webDir?: string | null;
  pollMs?: number;
}

export interface RunningShare {
  port: number;
  hosts: string[];
  close(): Promise<void>;
}

const ANY = new Set(['0.0.0.0', '::', '']);

export async function startShareListener(opts: ShareListenerStart): Promise<RunningShare> {
  if (!opts.hosts.length) throw new Error('no address to share on');
  const wildcard = opts.hosts.find((h) => ANY.has(h));
  if (wildcard !== undefined) throw new Error('the share listens on given addresses only, never on every address');
  const app = await createServerApp({
    home: opts.home,
    mode: 'local',
    token: newToken(),
    webDir: opts.webDir === undefined ? defaultWebDir() : opts.webDir,
    share: { hosts: opts.hosts, ...(opts.onPair ? { onPair: opts.onPair } : {}) },
    ...(opts.pollMs ? { pollMs: opts.pollMs } : {}),
  });
  const tls = { key: fs.readFileSync(opts.key), cert: fs.readFileSync(opts.cert) };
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
    for (const host of opts.hosts) {
      const server = https.createServer(tls, app.handler);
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
    hosts: [...opts.hosts],
    close: async () => {
      await closeAll();
      await app.close();
    },
  };
}
