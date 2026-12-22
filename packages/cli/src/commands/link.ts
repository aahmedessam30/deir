// deir link <server-url> | link status | unlink: this laptop's link to a Deir server.
// The link code is read from the terminal (hidden) or the first line of stdin, never from the arguments, so
// it is not kept in the shell history. Linking and unlinking are for a human at a terminal only.
import { deirHome, LinkError, linkLaptop, linkStatus, unlinkLaptop, type LinkStatus } from '@deir/core';
import { err, isAgentSession, out, outJson, parse, promptHidden, readStdin, UsageError } from '../args.js';

function refuseAgents(cmd: string): boolean {
  if (!isAgentSession()) return false;
  err(`deir ${cmd} is for a human at a terminal, not for an agent session.`);
  return true;
}

function describe(s: LinkStatus): string[] {
  if (s.state === 'unlinked') return ['not linked to a server (local only). Link with: deir link https://deir.example.com'];
  const who = s.user?.name ? ` as ${s.user.name}` : '';
  if (s.state === 'linked') return [`linked to ${s.server_url}${who}`, `device ${s.device_name} (${s.device_id}); the token is renewed after ${s.rotate_after}`];
  return [
    `unlinked by the server (${s.state === 'expired' ? 'the token was unused for 90 days' : 'the device was revoked'}): ${s.server_url}`,
    ...(s.last_error ? [s.last_error] : []),
    'Link again with a new code: deir unlink, then deir link <server-url>',
  ];
}

async function readCode(): Promise<string> {
  if (!process.stdin.isTTY) return ((await readStdin()).split(/\r?\n/)[0] ?? '').trim();
  return (await promptHidden('Link code (from the server: Settings, Devices, Link a laptop): ')).trim();
}

/** deir link <server-url> [--name <device name>] | deir link status [--json] */
export async function linkCommand(argv: string[]): Promise<number> {
  const [first, ...rest] = argv;
  if (first === 'status') {
    const a = parse(rest, { json: { type: 'boolean' } });
    const s = linkStatus(deirHome());
    if (a.bool('json')) outJson(s);
    else out(...describe(s));
    return 0;
  }
  if (refuseAgents('link')) return 3;
  const a = parse(argv, { name: { type: 'string' } });
  const [url, extra] = a.positionals;
  if (!url) throw new UsageError('usage: deir link <server-url> [--name <device name>]  (the code is asked for, or read from stdin) | deir link status [--json]');
  if (extra !== undefined) throw new UsageError('the link code is not taken as an argument (it would stay in your shell history); run "deir link <server-url>" and type it when asked, or pipe it on stdin');
  try {
    const s = await linkLaptop({ serverUrl: url, code: await readCode(), home: deirHome(), ...(a.str('name') ? { deviceName: a.str('name')! } : {}) });
    out(...describe(s));
    return 0;
  } catch (e) {
    if (e instanceof LinkError) {
      err(`deir link: ${e.message} (${e.code})`);
      return 1;
    }
    throw e;
  }
}

/** deir unlink */
export async function unlinkCommand(argv: string[]): Promise<number> {
  if (refuseAgents('unlink')) return 3;
  parse(argv, {});
  const r = await unlinkLaptop({ home: deirHome() });
  if (!r.was_linked) out('not linked to a server; nothing to do');
  else if (r.told_server) out(`unlinked from ${r.server_url}; the server revoked this device`);
  else out(`unlinked here; the server at ${r.server_url} was not told (offline or refused): revoke this device on its Devices list`);
  return 0;
}
