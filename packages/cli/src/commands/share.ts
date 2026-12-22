// deir share | share stop | share list | share revoke <id>: open this computer's office on a phone. While
// "deir share" runs, the office also listens (https only) on this computer's network address, and a phone
// pairs once by scanning the QR code. Every form is for a human at a terminal: agent sessions are refused.
import {
  clearShareState, createPairingCode, deirHome, encodeQr, ensureShareCert, listPhones, pairingUrl, processAlive, qrTerminal, readShareState, revokePhone,
  SHARE_PORT, shareAddresses, shareStillWanted, writeShareState, type ShareAddress,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';

const USAGE = 'usage: deir share [--port <n>] [--address <ip>] [--no-tailscale] | deir share stop | deir share list [--json] | deir share revoke <id>';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function printCode(home: string, addresses: ShareAddress[], port: number): void {
  const { code, expires_at } = createPairingCode(home);
  const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  for (const a of addresses) {
    const url = pairingUrl(a, port, code);
    out('', a.kind === 'lan' ? 'Same Wi-Fi: scan with the phone camera' : 'Tailscale (from anywhere on your tailnet): scan with the phone camera', '', qrTerminal(encodeQr(url), { color }), '', `  ${url}`);
  }
  out('', `This code works once, until ${new Date(expires_at).toLocaleTimeString()}.${process.stdin.isTTY ? ' Press Enter for a new one.' : ''}`);
}

async function start(argv: string[]): Promise<number> {
  const a = parse(argv, { port: { type: 'string' }, address: { type: 'string' }, 'no-tailscale': { type: 'boolean' } });
  if (a.positionals.length) throw new UsageError(USAGE);
  const home = deirHome();
  const running = readShareState(home);
  if (running) {
    err(`already sharing (process ${running.pid}, port ${running.port}). Stop it first: deir share stop`);
    return 1;
  }
  const port = a.str('port') === undefined ? SHARE_PORT : Number(a.str('port'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--port must be a port number (1-65535)');
  let addresses = shareAddresses();
  if (a.bool('no-tailscale')) addresses = addresses.filter((x) => x.kind !== 'tailscale');
  const pick = a.str('address');
  if (pick) {
    addresses = addresses.filter((x) => x.host === pick);
    if (!addresses.length) {
      err(`${pick} is not a private network address of this computer. Found: ${shareAddresses().map((x) => x.host).join(', ') || 'none'}`);
      return 1;
    }
  }
  if (!addresses.length) {
    err('no private network address found: connect this computer to the same Wi-Fi as the phone (or install Tailscale), then try again');
    return 1;
  }
  const cert = ensureShareCert(home, addresses.map((x) => x.host));
  const { startShareListener } = await import('@deir/server');
  const listener = await startShareListener({
    home,
    hosts: addresses.map((x) => x.host),
    port,
    cert: cert.cert,
    key: cert.key,
    onPair: (p) => out('', `A phone paired: ${p.name} (${p.id}) from ${p.ip}. Not yours? deir share revoke ${p.id}`),
  });
  writeShareState({ pid: process.pid, port: listener.port, addresses, started_at: new Date().toISOString(), fingerprint: cert.fingerprint }, home);
  out(
    `Sharing this office on ${addresses.map((x) => `https://${x.host}:${listener.port}/`).join(' and ')}`,
    'Only paired phones get in. The phone warns about the certificate the first time, unless you install',
    `the Deir share certificate authority on it: ${cert.caCert}`,
    `Certificate fingerprint (SHA-256): ${cert.fingerprint}`,
    'The /share page of the dashboard shows the same code, and the paired phones.',
  );
  printCode(home, addresses, listener.port);
  out('', 'Ctrl+C (or "deir share stop") stops sharing. Paired phones stay paired until you revoke them.');

  return new Promise<number>((resolve) => {
    let done = false;
    const stop = async (why: string) => {
      if (done) return;
      done = true;
      clearInterval(watch);
      process.stdin.pause();
      clearShareState(home, process.pid);
      await listener.close();
      out(why);
      resolve(0);
    };
    // "deir share stop" and the dashboard's Stop remove the state file.
    const watch = setInterval(() => {
      if (!shareStillWanted(process.pid, home)) void stop('Stopped sharing.');
    }, 1000);
    process.once('SIGINT', () => void stop('Stopped sharing.'));
    process.once('SIGTERM', () => void stop('Stopped sharing.'));
    if (process.stdin.isTTY) {
      process.stdin.on('data', () => {
        try {
          printCode(home, addresses, listener.port);
        } catch (e) {
          err(e instanceof Error ? e.message : String(e));
        }
      });
      process.stdin.resume();
    }
  });
}

async function stopShare(argv: string[]): Promise<number> {
  parse(argv, {});
  const home = deirHome();
  const s = readShareState(home);
  if (!s) {
    clearShareState(home);
    out('not sharing; nothing to stop');
    return 0;
  }
  clearShareState(home);
  for (let i = 0; i < 50 && processAlive(s.pid); i++) await sleep(100);
  if (processAlive(s.pid)) {
    try {
      process.kill(s.pid);
    } catch {
      // gone meanwhile
    }
  }
  out('Stopped sharing. Paired phones stay paired (deir share list); deir share revoke <id> unpairs one.');
  return 0;
}

function list(argv: string[]): number {
  const a = parse(argv, { json: { type: 'boolean' } });
  const home = deirHome();
  const s = readShareState(home);
  const phones = listPhones(home);
  if (a.bool('json')) {
    outJson({ sharing: s !== null, ...(s ? { port: s.port, addresses: s.addresses, started_at: s.started_at } : {}), phones });
    return 0;
  }
  out(s ? `sharing on ${s.addresses.map((x) => `https://${x.host}:${s.port}/`).join(' and ')} since ${s.started_at}` : 'not sharing (start with: deir share)');
  if (!phones.length) out('no paired phones');
  for (const p of phones) out(`${p.id}  ${p.name}  paired ${p.created_at}  last seen ${p.last_seen_at ?? 'never'}${p.last_ip ? ` from ${p.last_ip}` : ''}`);
  return 0;
}

function revoke(argv: string[]): number {
  const a = parse(argv, {});
  const [id, extra] = a.positionals;
  if (!id || extra !== undefined) throw new UsageError('usage: deir share revoke <id>  (ids: deir share list)');
  if (!revokePhone(id, deirHome())) {
    err(`no paired phone ${id} (deir share list shows them)`);
    return 1;
  }
  out(`revoked ${id}: that phone is out now`);
  return 0;
}

/** deir share [stop | list | revoke <id>] */
export async function shareCommand(argv: string[]): Promise<number> {
  if (isAgentSession()) {
    err('deir share is for a human at a terminal, not for an agent session: it opens the office to the network.');
    return 3;
  }
  const [sub, ...rest] = argv;
  if (sub === undefined || sub.startsWith('-')) return start(argv);
  if (sub === 'stop') return stopShare(rest);
  if (sub === 'list') return list(rest);
  if (sub === 'revoke') return revoke(rest);
  throw new UsageError(USAGE);
}
