// A proper certificate for the Tailscale address of "deir share": when Tailscale is installed (its
// "tailscale" command is on the PATH) and the owner said yes once, Deir runs that command to get the
// certificate of this computer's tailnet name (tailscale cert, *.ts.net). Deir never downloads Tailscale.
// The answer is remembered in the settings; any failure means the share's own certificate, as before.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readSetting, writeSetting } from './db/settings.js';
import { shareDir } from './share.js';

const CONSENT_KEY = 'share:tailscale_cert';
const RUN_TIMEOUT_MS = 60_000;

/** The remembered answer: yes, no, or undefined (not asked yet). */
export function tailscaleConsent(home: string): 'yes' | 'no' | undefined {
  const v = readSetting(home, CONSENT_KEY);
  return v === 'yes' || v === 'no' ? v : undefined;
}

/** Remember an answer, or forget it (null): the next "deir share" asks again. */
export function setTailscaleConsent(home: string, value: 'yes' | 'no' | null): void {
  writeSetting(home, CONSENT_KEY, value);
}

/**
 * The installed tailscale command: on the PATH, else where its installer puts it. A background office
 * started before Tailscale was installed keeps the old PATH, so the install folder is looked at too.
 */
export function findTailscale(env: NodeJS.ProcessEnv = process.env): string | null {
  const installed =
    process.platform === 'win32'
      ? [env.ProgramFiles ?? env.PROGRAMFILES].filter((d): d is string => Boolean(d)).map((d) => path.join(d, 'Tailscale'))
      : process.platform === 'darwin' && env.HOME !== undefined
        ? ['/Applications/Tailscale.app/Contents/MacOS']
        : [];
  const dirs = [...(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean), ...installed];
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? env.Pathext ?? '.EXE;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase()) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, `tailscale${ext}`);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** Runs the tailscale command. A .cmd (Windows) goes through the shell, so every argument is plain and quoted. */
function run(bin: string, args: string[], env: NodeJS.ProcessEnv): string {
  const viaShell = /\.(?:cmd|bat)$/i.test(bin);
  if (viaShell && [bin, ...args].some((a) => /["%!^&|<>]/.test(a))) throw new Error('unsafe argument');
  const quoted = viaShell ? args.map((a) => `"${a}"`) : args;
  return execFileSync(viaShell ? `"${bin}"` : bin, quoted, { env, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: viaShell });
}

export interface TailscaleCert {
  /** This computer's tailnet name (laptop.example.ts.net). */
  name: string;
  cert: string;
  key: string;
}

/**
 * The Tailscale certificate, or null: Tailscale is not installed, the owner said no (or was not asked:
 * `ask` missing, or it answered null), or the command failed. `ask` is called only when no answer is
 * remembered; its answer is remembered ("y" or "yes" is yes, anything else is no).
 */
export async function tailscaleCertificate(opts: { home: string; env?: NodeJS.ProcessEnv; ask?: () => Promise<string | null> }): Promise<TailscaleCert | null> {
  const env = opts.env ?? process.env;
  const bin = findTailscale(env);
  if (!bin) return null;
  let consent = tailscaleConsent(opts.home);
  if (consent === undefined) {
    const answer = opts.ask ? await opts.ask() : null;
    if (answer === null) return null;
    consent = /^\s*y(?:es)?\s*$/i.test(answer) ? 'yes' : 'no';
    setTailscaleConsent(opts.home, consent);
  }
  if (consent !== 'yes') return null;
  try {
    const status = JSON.parse(run(bin, ['status', '--json'], env)) as { Self?: { DNSName?: unknown } };
    const name = String(status.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(name)) return null;
    const dir = path.join(shareDir(opts.home), 'tls');
    fs.mkdirSync(dir, { recursive: true });
    const cert = path.join(dir, 'tailscale.crt');
    const key = path.join(dir, 'tailscale-key.pem');
    run(bin, ['cert', '--cert-file', cert, '--key-file', key, name], env);
    const x509 = new crypto.X509Certificate(fs.readFileSync(cert));
    if (!x509.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(key)))) return null;
    return { name, cert, key };
  } catch {
    return null;
  }
}
