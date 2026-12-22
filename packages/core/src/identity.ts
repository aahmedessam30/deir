// The name of the person at this machine (local mode), in this order:
//   1. the name they gave (asked once at install / first run, editable in Profile: preferences.name);
//   2. git's user.name;
//   3. the operating system account's display name (Windows full name, macOS full name, Linux GECOS);
//   4. nothing: the dashboard then greets them generically ("Good morning, Boss" / "صباح الخير يا مدير").
// Never "Local", and never a god's name (those belong to the agents).
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { cleanName, readPreferences } from './preferences.js';

function run(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch {
    return '';
  }
}

let gitCache: string | undefined;
let osCache: string | undefined;

/** git's global user.name; empty when git or the setting is missing. */
export function gitUserName(): string {
  gitCache ??= cleanName(run('git', ['config', '--global', 'user.name']));
  return gitCache;
}

/** The OS account's display name (not the login name); empty when the account has none. */
export function osDisplayName(): string {
  if (osCache !== undefined) return osCache;
  let name = '';
  if (process.platform === 'win32') {
    name = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '([adsi]"WinNT://$env:USERDOMAIN/$env:USERNAME,user").FullName']);
  } else if (process.platform === 'darwin') {
    name = run('id', ['-F']);
  } else {
    const user = os.userInfo().username;
    name = (run('getent', ['passwd', user]).split(':')[4] ?? '').split(',')[0] ?? '';
  }
  osCache = cleanName(name);
  return osCache;
}

/** Where a name came from: given (by the person), git, os, or none (the generic greeting). */
export type NameSource = 'given' | 'git' | 'os' | 'none';

/** The name to call the local owner by, and where it came from. */
export function ownerName(home: string): { name: string; source: NameSource } {
  const given = readPreferences(home).name;
  if (given) return { name: given, source: 'given' };
  const git = gitUserName();
  if (git) return { name: git, source: 'git' };
  const fromOs = osDisplayName();
  if (fromOs) return { name: fromOs, source: 'os' };
  return { name: '', source: 'none' };
}

/** For tests: forget the cached git and OS names. */
export function resetNameCache(values?: { git?: string; os?: string }): void {
  gitCache = values?.git;
  osCache = values?.os;
}
