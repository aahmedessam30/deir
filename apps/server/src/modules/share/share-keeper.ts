// "deir share --keep": the local office shares by itself whenever it runs, so a paired phone keeps working
// (and a tapped notification opens) without "deir share" in a terminal. Same port every time; the same
// certificate authority, so a phone that trusts it once keeps trusting it. When this computer's network
// address changes, the share moves to the new one within half a minute and says where it was before.
// "deir share stop" (or Stop on the /share page) stops it and turns keeping off. A "deir share" running in a
// terminal goes first: the office waits until it ends.
import {
  clearShareState, ensureShareCert, readShareState, setShareKeep, shareAddresses, shareKeep, shareStillWanted, tailscaleCertificate, writeShareState,
  type ShareAddress, type TailscaleCert,
} from '@deir/core';
import type { ProjectUpdates } from '../../server-options.js';
import { startShareListener, type RunningShare } from './share-listener.js';

export interface ShareKeeperOptions {
  /** How often the keeper looks at the setting and the state file, in ms. */
  everyMs?: number;
  /** How long after a failed start (or between address checks) it tries again, in ms. */
  retryMs?: number;
  /** This computer's addresses (tests pass their own). */
  addresses?: () => ShareAddress[];
  /** The Tailscale certificate, when the owner allowed it once (never asks). */
  tailscale?: (home: string) => Promise<TailscaleCert | null>;
  webDir?: string | null;
  projectUpdates?: ProjectUpdates;
  log?: (line: string) => void;
}

const sameHosts = (a: string[], b: string[]) => a.length === b.length && a.every((h, i) => h === b[i]);

/** Starts keeping the share; the returned function stops the keeper and closes its listener. */
export function startShareKeeper(home: string, opts: ShareKeeperOptions = {}): () => Promise<void> {
  const retryMs = opts.retryMs ?? 30_000;
  let running: { share: RunningShare; hosts: string[]; port: number } | null = null;
  let busy = false;
  let stopped = false;
  let nextLook = 0;

  const close = async (): Promise<void> => {
    const r = running;
    running = null;
    if (!r) return;
    clearShareState(home, process.pid);
    await r.share.close();
  };

  const check = async (): Promise<void> => {
    if (busy || stopped) return;
    busy = true;
    try {
      // Stopped from the /share page or "deir share stop": they remove the state file.
      if (running && !shareStillWanted(process.pid, home)) {
        const r = running;
        running = null;
        await r.share.close();
        setShareKeep(null, home);
        return;
      }
      const keep = shareKeep(home);
      if (!keep) {
        await close();
        return;
      }
      if (Date.now() < nextLook) return;
      nextLook = Date.now() + retryMs;
      if (!running) {
        const other = readShareState(home);
        if (other && other.pid !== process.pid) return;
      }
      let addresses = (opts.addresses ?? shareAddresses)();
      if (!keep.tailscale) addresses = addresses.filter((a) => a.kind !== 'tailscale');
      // Tailscale only, like "deir share", unless the home network was asked for (--lan or --no-tailscale).
      if (keep.tailscale && !keep.lan) addresses = addresses.filter((a) => a.kind === 'tailscale');
      const hosts = addresses.map((a) => a.host).sort();
      if (running && running.port === keep.port && sameHosts(running.hosts, hosts)) return;
      await close();
      if (!addresses.length) return;
      const cert = ensureShareCert(home, hosts);
      const tailnet = addresses.find((a) => a.kind === 'tailscale');
      const ts = tailnet ? await (opts.tailscale ?? ((h) => tailscaleCertificate({ home: h })))(home) : null;
      const shown: ShareAddress[] = addresses.map((a) => (a.kind === 'tailscale' && ts ? { kind: a.kind, host: ts.name, bind: a.host } : a));
      const share = await startShareListener({
        home,
        binds: shown.map((a) => (a.bind && ts ? { address: a.bind, host: a.host, cert: ts.cert, key: ts.key } : { address: a.host, cert: cert.cert, key: cert.key })),
        port: keep.port,
        ...(opts.webDir !== undefined ? { webDir: opts.webDir } : {}),
        ...(opts.projectUpdates ? { projectUpdates: opts.projectUpdates } : {}),
      });
      running = { share, hosts, port: keep.port };
      const lan = shown.filter((a) => a.kind === 'lan').map((a) => a.host);
      const before = keep.last_hosts ?? [];
      const moved = before.length > 0 && lan.length > 0 && !before.some((h) => lan.includes(h)) ? before : null;
      setShareKeep({ port: keep.port, tailscale: keep.tailscale, ...(keep.lan ? { lan: true } : {}), last_hosts: lan.length ? lan : before }, home);
      writeShareState(
        { pid: process.pid, port: share.port, addresses: shown, started_at: new Date().toISOString(), fingerprint: cert.fingerprint, by: 'office', ...(moved ? { moved_from: moved } : {}) },
        home,
      );
      opts.log?.(`Sharing this office on ${shown.map((a) => `https://${a.host}:${share.port}/`).join(' and ')}${moved ? ` (moved from ${moved.join(', ')})` : ''}`);
    } catch (e) {
      opts.log?.(`Could not share this office: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      busy = false;
    }
  };

  void check();
  const timer = setInterval(() => void check(), opts.everyMs ?? 2000);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    while (busy) await new Promise((r) => setTimeout(r, 20));
    await close();
  };
}
