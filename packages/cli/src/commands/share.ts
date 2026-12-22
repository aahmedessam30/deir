// deir share | share stop | share list | share revoke <id>: open this computer's office on a phone. While
// "deir share" runs, the office also listens (https only) on this computer's network address, and a phone
// pairs once by scanning the QR code. "deir share --keep" leaves that to the running office instead, every
// time it runs, until "deir share stop". Every form is for a human at a terminal: agent sessions are refused.
import readline from 'node:readline';
import {
  clearShareState, setTailscaleConsent, tailscaleCertificate, tailscaleConsent, createPairingCode, deirHome, encodeQr, ensureShareCert, listPhones, pairingUrl, processAlive, qrTerminal, readShareState, revokePhone,
  setShareKeep, SHARE_PORT, shareAddresses, shareKeep, shareStillWanted, writeShareState, findTailscale, type ShareAddress, type ShareState,
} from '@deir/core';
import { err, isAgentSession, out, outJson, parse, UsageError } from '../args.js';

const USAGE = 'usage: deir share [--keep] [--port <n>] [--address <ip>] [--no-tailscale] | deir share stop | deir share list [--json] | deir share revoke <id> | deir share tailscale [status|reset]';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Tailscale first: recommended for an iPhone (no certificate step when Tailscale's certificate is used). */
const ordered = (addresses: ShareAddress[]) => [...addresses].sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'tailscale' ? -1 : 1));

/**
 * Prints one QR code only, so a small terminal never shows two big codes one under the other: the
 * recommended one by default, `which` picks another. The other ways in are listed as one line each.
 */
function printCode(home: string, addresses: ShareAddress[], port: number, which = 0): void {
  const { code, expires_at } = createPairingCode(home);
  const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  const list = ordered(addresses);
  const shown = list[which % Math.max(list.length, 1)];
  if (!shown) return;
  const title = (a: ShareAddress) =>
    a.kind === 'lan' ? 'Same Wi-Fi' : 'Tailscale (recommended for iPhone, works from anywhere on your tailnet)';
  const url = pairingUrl(shown, port, code);
  out(
    '',
    `>>> Scan this code with the phone camera: ${title(shown)}`,
    ...(shown.kind === 'lan' ? ['    For notifications the phone must trust the Deir share certificate first (see "deir share" docs).'] : []),
    '',
    qrTerminal(encodeQr(url), { color }),
    '',
    `  ${url}`,
  );
  const others = list.filter((a) => a !== shown);
  const time = new Date(expires_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  out('', `This code works once, until ${time}.${process.stdin.isTTY ? ' Press Enter for a new one.' : ''}`);
  if (others.length) {
    out(
      `Other way in: ${others.map(title).join(', ')}.${process.stdin.isTTY ? ' Type w and press Enter to show its code instead.' : ''}`,
      'The /share page of the dashboard shows every code side by side.',
    );
  }
}

/** Asks once, at a terminal, whether Deir may run the installed tailscale command. Enter means no. */
function askTailscale(): Promise<string | null> {
  if (!process.stdin.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    rl.question(
      'Tailscale is installed. May Deir run your "tailscale cert" command to get a proper certificate for this computer\'s tailnet name, so the phone shows no warning there? The answer is remembered ("deir share tailscale reset" asks again). [y/N] ',
      (answer) => {
        rl.close();
        resolve(answer);
      },
    );
  });
}

/** Waits for the running office to share (it looks every 2 seconds), or null after `ms`. */
async function officeShare(home: string, ms: number): Promise<ShareState | null> {
  for (let waited = 0; waited <= ms; waited += 500) {
    const s = readShareState(home);
    if (s?.by === 'office') return s;
    await sleep(500);
  }
  return null;
}

/** deir share --keep: the office shares whenever it runs, on the same port; this prints the pairing code. */
async function keep(home: string, port: number, tailscale: boolean): Promise<number> {
  // Asked here, at the terminal, once: the office never asks.
  if (tailscale && findTailscale() && tailscaleConsent(home) === undefined) {
    const answer = await askTailscale();
    if (answer !== null) setTailscaleConsent(home, /^\s*y(?:es)?\s*$/i.test(answer) ? 'yes' : 'no');
  }
  const before = shareKeep(home);
  setShareKeep({ port, tailscale, ...(before?.last_hosts ? { last_hosts: before.last_hosts } : {}) }, home);
  const s = await officeShare(home, 10_000);
  if (!s) {
    out(
      `Kept on: the office shares with your phones on port ${port} whenever it runs, until "deir share stop".`,
      'The office is not running (or a "deir share" terminal shares now). Start it ("deir office", or "deir service install"), then run "deir share --keep" again for a pairing code.',
    );
    return 0;
  }
  out(
    `Kept on: the office shares on ${s.addresses.map((x) => `https://${x.host}:${s.port}/`).join(' and ')} whenever it runs, until "deir share stop".`,
    'Pair a phone once. It then stays paired, and gets notifications when you turn them on in Settings on the phone.',
  );
  printCode(home, s.addresses, s.port);
  return 0;
}

async function start(argv: string[]): Promise<number> {
  const a = parse(argv, { port: { type: 'string' }, address: { type: 'string' }, 'no-tailscale': { type: 'boolean' }, keep: { type: 'boolean' } });
  if (a.positionals.length) throw new UsageError(USAGE);
  const home = deirHome();
  const port = a.str('port') === undefined ? SHARE_PORT : Number(a.str('port'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--port must be a port number (1-65535)');
  if (a.bool('keep')) {
    if (a.str('address')) throw new UsageError('--keep shares on every network address of this computer, so it follows a change of address; leave out --address');
    return keep(home, port, !a.bool('no-tailscale'));
  }
  const running = readShareState(home);
  if (running) {
    err(`already sharing (${running.by === 'office' ? 'the office keeps sharing' : `process ${running.pid}`}, port ${running.port}). Stop it first: deir share stop`);
    return 1;
  }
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
  // The Tailscale address gets Tailscale's own certificate for its name, when the owner allowed it once.
  const tailnet = addresses.find((x) => x.kind === 'tailscale');
  const ts = tailnet ? await tailscaleCertificate({ home, ask: askTailscale }) : null;
  if (tailnet && ts) {
    tailnet.bind = tailnet.host;
    tailnet.host = ts.name;
  }
  const { startShareListener } = await import('@deir/server');
  const listener = await startShareListener({
    home,
    binds: addresses.map((x) => (x.bind && ts ? { address: x.bind, host: x.host, cert: ts.cert, key: ts.key } : { address: x.host, cert: cert.cert, key: cert.key })),
    port,
    onPair: (p) => out('', `A phone paired: ${p.name} (${p.id}) from ${p.ip}. Not yours? deir share revoke ${p.id}`),
  });
  writeShareState({ pid: process.pid, port: listener.port, addresses, started_at: new Date().toISOString(), fingerprint: cert.fingerprint }, home);
  out(
    `Sharing this office on ${addresses.map((x) => `https://${x.host}:${listener.port}/`).join(' and ')}`,
    'Only paired phones get in. The phone warns about the certificate the first time, unless you install',
    `the Deir share certificate authority on it: ${cert.caCert}`,
    `Certificate fingerprint (SHA-256): ${cert.fingerprint}`,
    ...(ts ? [`On Tailscale the office uses Tailscale's certificate for ${ts.name}: no warning there.`] : []),
    'The /share page of the dashboard shows the codes, and the paired phones.',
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
      let which = 0;
      process.stdin.on('data', (chunk) => {
        try {
          if (/^\s*w\s*$/i.test(String(chunk))) which += 1;
          printCode(home, addresses, listener.port, which);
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
  const kept = shareKeep(home) !== null;
  setShareKeep(null, home);
  const s = readShareState(home);
  if (!s) {
    clearShareState(home);
    out(kept ? 'Stopped keeping the share on. Paired phones stay paired (deir share list).' : 'not sharing; nothing to stop');
    return 0;
  }
  clearShareState(home);
  // The office stops its share by itself when the state file is gone; it is never killed.
  if (s.by === 'office') {
    out('Stopped sharing: the office no longer shares. Paired phones stay paired (deir share list); deir share revoke <id> unpairs one.');
    return 0;
  }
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
    outJson({ sharing: s !== null, kept: shareKeep(home) !== null, ...(s ? { port: s.port, addresses: s.addresses, started_at: s.started_at, ...(s.moved_from ? { moved_from: s.moved_from } : {}) } : {}), phones });
    return 0;
  }
  const kept = shareKeep(home);
  out(s ? `sharing on ${s.addresses.map((x) => `https://${x.host}:${s.port}/`).join(' and ')} since ${s.started_at}${s.by === 'office' ? ' (the office keeps it on)' : ''}` : kept ? `kept on (port ${kept.port}): the office shares when it runs` : 'not sharing (start with: deir share, or deir share --keep)');
  if (s?.moved_from?.length) out(`this computer's address changed from ${s.moved_from.join(', ')}: a phone that added Deir to its home screen from the old address needs the new one (scan a new code). Reserve this computer's address in your router so it stays the same.`);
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

/** deir share tailscale [status|reset]: the remembered answer about running the installed tailscale command. */
function tailscale(argv: string[]): number {
  const a = parse(argv, {});
  const [what = 'status', extra] = a.positionals;
  if (extra !== undefined || (what !== 'status' && what !== 'reset')) throw new UsageError('usage: deir share tailscale [status|reset]');
  const home = deirHome();
  if (what === 'reset') {
    setTailscaleConsent(home, null);
    out('Forgot the answer: the next "deir share" asks again before running tailscale.');
    return 0;
  }
  const c = tailscaleConsent(home);
  out(c === 'yes' ? 'Deir may run your tailscale command for a certificate ("deir share tailscale reset" to ask again).' : c === 'no' ? 'Deir does not run your tailscale command ("deir share tailscale reset" to ask again).' : 'Not asked yet: "deir share" asks when Tailscale is installed.');
  return 0;
}

/** deir share [stop | list | revoke <id> | tailscale [status|reset]] */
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
  if (sub === 'tailscale') return tailscale(rest);
  throw new UsageError(USAGE);
}
