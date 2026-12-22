// deir service install|uninstall|start|stop|restart|status|run   the office as an always-on background service
// deir service domain <name.test> [--https-port <n>] | --remove     an optional local domain with https
// Per user, with no admin rights: Windows starts it at sign-in from HKCU\...\Run (hidden), macOS from a
// LaunchAgent, Linux from a systemd --user unit. "run" is the supervisor all three start: it runs the office
// and starts it again when it stops (crash, killed), with a short back-off. Logs: DEIR_HOME/logs/office.log.
import { askNameOnce } from './prefs.js';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deirHome, ensureLocalCert, hostsStatus, isLocalDomain, portInUse, setHostsEntry, tlsDir } from '@deir/core';
import { localToken } from '@deir/server';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';

/** DEIR_HOME/office/config.json: what the background office (and a plain "deir office") uses. */
export interface OfficeConfig {
  port?: number;
  /** A local domain served over https (deir.test), set by "deir service domain". */
  domain?: string;
  https_port?: number;
}

export function officeDir(home = deirHome()): string {
  return path.join(home, 'office');
}

export function readOfficeConfig(home = deirHome()): OfficeConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(officeDir(home), 'config.json'), 'utf8')) as Record<string, unknown>;
    const c: OfficeConfig = {};
    if (typeof raw.port === 'number') c.port = raw.port;
    if (typeof raw.domain === 'string' && isLocalDomain(raw.domain)) c.domain = raw.domain;
    if (typeof raw.https_port === 'number') c.https_port = raw.https_port;
    return c;
  } catch {
    return {};
  }
}

/**
 * The local domain the links use: the one set by "deir service domain", once the hosts file sends it to
 * this machine. Until then (the hosts line needs admin rights) the links stay on deir.localhost.
 */
export function activeDomain(c: OfficeConfig): string | null {
  return c.domain && hostsStatus(c.domain).present ? c.domain : null;
}

function writeOfficeConfig(c: OfficeConfig, home = deirHome()): void {
  fs.mkdirSync(officeDir(home), { recursive: true });
  fs.writeFileSync(path.join(officeDir(home), 'config.json'), `${JSON.stringify(c, null, 2)}\n`);
}

const LABEL = 'dev.deir.office';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_VALUE = 'DeirOffice';

function mainScript(): string {
  // dist/commands/service.js -> dist/main.js
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'main.js');
}

function logFile(home = deirHome()): string {
  return path.join(home, 'logs', 'office.log');
}

function pidFile(home = deirHome()): string {
  return path.join(officeDir(home), 'service.pid');
}

function readPid(home = deirHome()): number | null {
  try {
    const pid = Number(fs.readFileSync(pidFile(home), 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

function q(s: string): string {
  return `"${s.replace(/"/g, '\\"')}"`;
}

interface Autostart {
  kind: string;
  file: string | null;
  installed: boolean;
}

function vbsFile(home = deirHome()): string {
  return path.join(officeDir(home), 'start-hidden.vbs');
}

function autostart(home = deirHome()): Autostart {
  if (process.platform === 'win32') {
    const r = spawnSync('reg', ['query', RUN_KEY, '/v', RUN_VALUE], { encoding: 'utf8', windowsHide: true });
    return { kind: `Windows sign-in (${RUN_KEY}\\${RUN_VALUE})`, file: vbsFile(home), installed: r.status === 0 };
  }
  if (process.platform === 'darwin') {
    const file = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
    return { kind: 'macOS LaunchAgent', file, installed: fs.existsSync(file) };
  }
  const file = path.join(os.homedir(), '.config', 'systemd', 'user', 'deir-office.service');
  return { kind: 'systemd --user unit', file, installed: fs.existsSync(file) };
}

function installAutostart(home: string): string[] {
  const node = process.execPath;
  const main = mainScript();
  const lines: string[] = [];
  if (process.platform === 'win32') {
    // A tiny VBScript starts node with no window; the Run key starts it at every sign-in.
    const vbs = vbsFile(home);
    fs.mkdirSync(path.dirname(vbs), { recursive: true });
    const cmd = `""${node}"" ""${main}"" service run`;
    fs.writeFileSync(vbs, `' Starts the Deir office in the background (made by "deir service install").\r\nCreateObject("WScript.Shell").Run "${cmd}", 0, False\r\n`);
    const r = spawnSync('reg', ['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', `wscript.exe ${q(vbs)}`, '/f'], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`could not add the sign-in entry: ${(r.stderr || r.stdout).trim()}`);
    lines.push(`Starts at sign-in: ${RUN_KEY}\\${RUN_VALUE} -> wscript.exe ${vbs}`);
  } else if (process.platform === 'darwin') {
    const a = autostart(home);
    const file = a.file as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${node}</string><string>${main}</string><string>service</string><string>run</string></array>
  <key>EnvironmentVariables</key><dict><key>DEIR_HOME</key><string>${home}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${logFile(home)}</string>
  <key>StandardErrorPath</key><string>${logFile(home)}</string>
</dict></plist>
`,
    );
    spawnSync('launchctl', ['unload', file], { stdio: 'ignore' });
    const r = spawnSync('launchctl', ['load', '-w', file], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`launchctl load failed: ${(r.stderr || r.stdout).trim()}`);
    lines.push(`LaunchAgent: ${file} (starts at login, kept alive by launchd)`);
  } else {
    const a = autostart(home);
    const file = a.file as string;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `[Unit]
Description=Deir office (local dashboard)

[Service]
ExecStart=${q(node)} ${q(main)} service run
Environment=DEIR_HOME=${home}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`,
    );
    for (const args of [['daemon-reload'], ['enable', '--now', 'deir-office.service']]) {
      const r = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`systemctl --user ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
    }
    lines.push(`systemd --user unit: ${file} (to start it at boot before you log in: loginctl enable-linger, once)`);
  }
  return lines;
}

function removeAutostart(home: string): string[] {
  const a = autostart(home);
  if (process.platform === 'win32') {
    if (a.installed) spawnSync('reg', ['delete', RUN_KEY, '/v', RUN_VALUE, '/f'], { stdio: 'ignore', windowsHide: true });
    fs.rmSync(vbsFile(home), { force: true });
  } else if (process.platform === 'darwin') {
    if (a.file && fs.existsSync(a.file)) {
      spawnSync('launchctl', ['unload', '-w', a.file], { stdio: 'ignore' });
      fs.rmSync(a.file, { force: true });
    }
  } else if (a.file && fs.existsSync(a.file)) {
    spawnSync('systemctl', ['--user', 'disable', '--now', 'deir-office.service'], { stdio: 'ignore' });
    fs.rmSync(a.file, { force: true });
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
  }
  return a.installed ? [`Removed: ${a.kind}${a.file ? ` (${a.file})` : ''}`] : [];
}

/** Start the supervisor now, in the background (Windows; launchd and systemd start their own). */
function startNow(home: string): void {
  if (readPid(home)) return;
  const child = spawn(process.execPath, [mainScript(), 'service', 'run'], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, DEIR_HOME: home } });
  child.unref();
}

function stopNow(home: string): boolean {
  const pid = readPid(home);
  if (!pid) return false;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      process.kill(pid, 'SIGTERM');
    }
  }
  fs.rmSync(pidFile(home), { force: true });
  return true;
}

function links(home: string): { home: string; first: string; https?: string } {
  const c = readOfficeConfig(home);
  const port = c.port ?? 4417;
  const token = localToken(home);
  const plain = `http://deir.localhost:${port}/`;
  const domain = activeDomain(c);
  const secure = domain ? `https://${domain}${(c.https_port ?? 4418) === 443 ? '' : `:${c.https_port ?? 4418}`}/` : undefined;
  return { home: secure ?? plain, first: `${secure ?? plain}?token=${token}`, ...(secure ? { https: secure } : {}) };
}

/** Open a link in the default browser. */
export function openBrowser(url: string): void {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => undefined);
  child.unref();
}

/** The supervisor: run the office, start it again when it stops, until this process is stopped. */
async function supervise(home: string): Promise<number> {
  fs.mkdirSync(path.dirname(logFile(home)), { recursive: true });
  fs.mkdirSync(officeDir(home), { recursive: true });
  fs.writeFileSync(pidFile(home), String(process.pid));
  let delay = 1000;
  let stopping = false;
  let child: ReturnType<typeof spawn> | null = null;
  const stop = () => {
    stopping = true;
    child?.kill();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  for (;;) {
    const log = fs.openSync(logFile(home), 'a');
    fs.writeSync(log, `\n[${new Date().toISOString()}] starting the office\n`);
    const started = Date.now();
    child = spawn(process.execPath, [mainScript(), 'office', '--service'], { stdio: ['ignore', log, log], windowsHide: true, env: { ...process.env, DEIR_HOME: home } });
    const code: number = await new Promise((resolve) => child?.once('exit', (c) => resolve(c ?? 1)));
    fs.writeSync(log, `[${new Date().toISOString()}] the office stopped (exit ${code})\n`);
    fs.closeSync(log);
    if (stopping) break;
    delay = Date.now() - started > 60_000 ? 1000 : Math.min(delay * 2, 30_000);
    await new Promise((r) => setTimeout(r, delay));
  }
  fs.rmSync(pidFile(home), { force: true });
  return 0;
}

function humanOnly(what: string): void {
  if (isAgentSession()) throw new UsageError(`${what} changes this computer: the human runs it in their own terminal`);
}

export async function serviceCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  const home = deirHome();
  const a = parse(rest, { port: { type: 'string' }, 'https-port': { type: 'string' }, remove: { type: 'boolean' }, json: { type: 'boolean' }, 'no-open': { type: 'boolean' } });
  const config = readOfficeConfig(home);
  switch (sub) {
    case 'run':
      return supervise(home);
    case 'install': {
      humanOnly('installing the background office');
      await askNameOnce();
      if (a.str('port')) {
        const port = Number(a.str('port'));
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--port must be a number from 1 to 65535');
        writeOfficeConfig({ ...config, port }, home);
      }
      const port = readOfficeConfig(home).port ?? 4417;
      if (!readPid(home) && (await portInUse(port))) {
        throw new UsageError(`port ${port} is already in use (a "deir office" in a terminal, or another program). Stop it first, or install on another port: deir service install --port <n>`);
      }
      const lines = installAutostart(home);
      if (process.platform === 'win32') startNow(home);
      for (let i = 0; i < 40 && !(await portInUse(port)); i++) await new Promise((r) => setTimeout(r, 250));
      const l = links(home);
      out(
        ...lines,
        `Logs: ${logFile(home)}`,
        (await portInUse(port)) ? `Running on 127.0.0.1:${port} (this computer only).` : 'Not answering yet: see the log.',
        '',
        `Open once in each browser (signs that browser in): ${l.first}`,
        `Then bookmark: ${l.home}`,
        'After "npm run build" a refresh shows the new dashboard; after a change to the server code: deir service restart.',
        'Undo: deir service uninstall',
      );
      if (!a.bool('no-open')) openBrowser(l.first);
      return 0;
    }
    case 'uninstall': {
      humanOnly('removing the background office');
      const stopped = stopNow(home);
      const lines = removeAutostart(home);
      out(...lines, stopped ? 'Stopped the background office.' : 'The background office was not running.', `Kept: ${officeDir(home)} (token, settings, certificates) and the log. Delete the folder to forget them.`);
      return 0;
    }
    case 'start':
      if (process.platform === 'darwin') spawnSync('launchctl', ['load', '-w', autostart(home).file as string], { stdio: 'inherit' });
      else if (process.platform === 'linux') spawnSync('systemctl', ['--user', 'start', 'deir-office.service'], { stdio: 'inherit' });
      else startNow(home);
      out('Started.');
      return 0;
    case 'stop':
      if (process.platform === 'linux' && autostart(home).installed) spawnSync('systemctl', ['--user', 'stop', 'deir-office.service'], { stdio: 'inherit' });
      else if (process.platform === 'darwin' && autostart(home).installed) spawnSync('launchctl', ['unload', autostart(home).file as string], { stdio: 'inherit' });
      out(stopNow(home) ? 'Stopped.' : 'It was not running.');
      return 0;
    case 'restart': {
      // Restarting the office (not the supervisor) is enough for new server code: kill the office child.
      if (process.platform === 'linux' && autostart(home).installed) spawnSync('systemctl', ['--user', 'restart', 'deir-office.service'], { stdio: 'inherit' });
      else {
        stopNow(home);
        if (process.platform === 'darwin' && autostart(home).installed) spawnSync('launchctl', ['load', '-w', autostart(home).file as string], { stdio: 'inherit' });
        else startNow(home);
      }
      const port = config.port ?? 4417;
      for (let i = 0; i < 40 && !(await portInUse(port)); i++) await new Promise((r) => setTimeout(r, 250));
      out((await portInUse(port)) ? `Restarted: ${links(home).home}` : `Not answering yet: see ${logFile(home)}`);
      return 0;
    }
    case 'status':
    case undefined: {
      const port = config.port ?? 4417;
      const s = autostart(home);
      const pid = readPid(home);
      const answering = await portInUse(port);
      const httpsOn = config.domain ? await portInUse(config.https_port ?? 4418) : false;
      const l = links(home);
      const status = {
        autostart: { kind: s.kind, installed: s.installed, file: s.file },
        running: pid !== null,
        pid,
        port,
        answering,
        domain: config.domain ?? null,
        https: config.domain ? { port: config.https_port ?? 4418, answering: httpsOn, hosts: hostsStatus(config.domain).present } : null,
        url: l.home,
        log: logFile(home),
      };
      if (a.bool('json')) outJson(status);
      else {
        out(
          `Starts at sign-in: ${s.installed ? 'yes' : 'no'} (${s.kind})`,
          `Running: ${pid ? `yes (supervisor pid ${pid})` : 'no'}; 127.0.0.1:${port} ${answering ? 'answers' : 'does not answer'}`,
          ...(config.domain
            ? [`Domain: https://${config.domain}:${config.https_port ?? 4418} ${httpsOn ? 'answers' : 'does not answer'}; hosts entry ${status.https?.hosts ? 'present' : 'missing (see "deir service domain")'}`]
            : []),
          `Link: ${l.home}  (first time in a browser: deir office)`,
          `Log: ${logFile(home)}`,
        );
      }
      return 0;
    }
    case 'domain': {
      const domain = a.positionals[0] ?? config.domain;
      if (a.bool('remove')) {
        humanOnly('removing the local domain');
        if (!config.domain) {
          out('No local domain is set.');
          return 0;
        }
        const st = hostsStatus(config.domain);
        const next = { ...config };
        delete next.domain;
        delete next.https_port;
        writeOfficeConfig(next, home);
        out(`The office no longer serves https://${config.domain} (after "deir service restart").`);
        if (st.present) {
          if (st.writable) {
            setHostsEntry(config.domain, false);
            out(`Removed ${config.domain} from ${st.file}.`);
          } else out(`To take it out of ${st.file} too (needs admin), remove the line ending in "# added by deir".`);
        }
        out(
          process.platform === 'win32'
            ? 'To forget the local CA: certmgr.msc > Trusted Root Certification Authorities > Certificates > "Deir local CA", delete.'
            : process.platform === 'darwin'
              ? 'To forget the local CA: Keychain Access > login > Certificates > "Deir local CA", delete.'
              : 'To forget the local CA: remove it from the browsers you added it to.',
        );
        return 0;
      }
      if (!domain) throw new UsageError('usage: deir service domain <name.test> [--https-port <n>] | --remove');
      humanOnly('setting up a local domain');
      if (!isLocalDomain(domain)) throw new UsageError(`"${domain}" is not a local domain: use a name ending in .test (deir.test) or .localhost`);
      const httpsPort = a.str('https-port') ? Number(a.str('https-port')) : (config.https_port ?? 4418);
      if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535) throw new UsageError('--https-port must be a number from 1 to 65535');
      const cert = ensureLocalCert(home, domain);
      writeOfficeConfig({ ...config, domain, https_port: httpsPort }, home);
      const lines = [`Certificate for ${domain} (and localhost, 127.0.0.1) in ${cert.dir}${cert.created ? ' (new)' : ''}, signed by Deir's own local CA (only valid for .test and .localhost names).`];
      const st = hostsStatus(domain);
      if (st.present) lines.push(`${st.file} already sends ${domain} to 127.0.0.1.`);
      else if (st.writable) {
        setHostsEntry(domain, true);
        lines.push(`Added to ${st.file}: ${st.line}`);
      } else {
        lines.push(
          `${st.file} needs admin rights, so Deir did not change it. Either:`,
          process.platform === 'win32'
            ? `  - run once in an admin PowerShell: Add-Content -Path "${st.file}" -Value "${st.line}"`
            : `  - run once: echo '${st.line}' | sudo tee -a ${st.file}`,
          `  - or skip the domain: http://deir.localhost:${config.port ?? 4417} works with no admin rights and no hosts entry.`,
        );
      }
      const ca = path.join(tlsDir(home), 'ca.crt');
      lines.push(
        'Trust the local CA once, so the browser shows the lock (no admin rights needed):',
        process.platform === 'win32'
          ? `  certutil -user -addstore Root "${ca}"     (Windows asks you to confirm)`
          : process.platform === 'darwin'
            ? `  security add-trusted-cert -r trustRoot -k ~/Library/Keychains/login.keychain-db "${ca}"`
            : `  Firefox/Chrome: Settings > Certificates > Authorities > Import "${ca}" (trust for websites)`,
        `Then: deir service restart, and open https://${domain}${httpsPort === 443 ? '' : `:${httpsPort}`}/ once with "deir office".`,
        ...(httpsPort === 443 && (await portInUse(443)) ? ['Port 443 is in use by another program (a local web server such as Laragon or IIS): keep the default --https-port 4418.'] : []),
        'Undo: deir service domain --remove',
      );
      out(...lines);
      return 0;
    }
    default:
      throw new UsageError('usage: deir service install [--port <n>] | uninstall | start | stop | restart | status | domain <name.test> [--https-port <n>] | domain --remove');
  }
}
