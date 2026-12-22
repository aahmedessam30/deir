// Project paths on every OS. A path may be given in Windows form (C:\Users\me\site, C:/Users/me/site,
// \\server\share\site), WSL form (/mnt/c/Users/me/site), or macOS/Linux form (/Users/me/site,
// /home/me/site, ~/site). Pure functions: they never touch the file system, so Windows input can be
// tested on any machine. The registry stores the path as given plus its normalized form.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The form a path was given in. */
export type PathStyle = 'windows' | 'unc' | 'wsl' | 'posix' | 'relative';

/** A parsed path. */
export interface ParsedPath {
  /** The text as given (trimmed, surrounding quotes removed). */
  given: string;
  style: PathStyle;
  /** Drive letter in upper case, for Windows and WSL drive paths. */
  drive?: string;
  /**
   * The normalized form: forward slashes, dots resolved, no trailing slash. Windows: "C:/Users/me/site";
   * UNC: "//server/share/site"; WSL and POSIX: "/mnt/c/Users/me/site", "/home/me/site".
   */
  normalized: string;
}

const WIN_DRIVE = /^([a-zA-Z]):(?:[\\/]|$)/;
const WSL_DRIVE = /^\/mnt\/([a-zA-Z])(?:\/|$)/;

function unquote(p: string): string {
  const t = p.trim();
  return t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) ? t.slice(1, -1).trim() : t;
}

function stripTrailing(p: string, keep: number): string {
  let out = p;
  while (out.length > keep && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

/** Parse and normalize a path given in any of the supported forms. */
export function parseProjectPath(input: string): ParsedPath {
  const given = unquote(input);
  if (!given) return { given, style: 'relative', normalized: '' };
  const win = given.match(WIN_DRIVE);
  if (win?.[1]) {
    const drive = win[1].toUpperCase();
    const rest = path.win32.normalize(given).slice(2).replace(/\\/g, '/');
    return { given, style: 'windows', drive, normalized: stripTrailing(`${drive}:${rest.startsWith('/') ? rest : `/${rest}`}`, 3) };
  }
  if (/^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(given)) {
    return { given, style: 'unc', normalized: stripTrailing(path.win32.normalize(given).replace(/\\/g, '/'), 2) };
  }
  if (given.startsWith('/')) {
    const normalized = stripTrailing(path.posix.normalize(given), 1);
    const wsl = normalized.match(WSL_DRIVE);
    if (wsl?.[1]) return { given, style: 'wsl', drive: wsl[1].toUpperCase(), normalized };
    return { given, style: 'posix', normalized };
  }
  // ~ and relative paths: normalized but not made absolute here (see resolveProjectPath).
  return { given, style: 'relative', normalized: stripTrailing(path.posix.normalize(given.replace(/\\/g, '/')), 1) };
}

/** True when a path is absolute in any supported form (Windows, UNC, WSL or POSIX). */
export function isAbsoluteAnyOs(p: string): boolean {
  const s = parseProjectPath(p).style;
  return s !== 'relative';
}

/** "C:/Users/me/x" -> "/mnt/c/Users/me/x". Other forms are returned unchanged. */
export function windowsToWsl(p: string): string {
  const parsed = parseProjectPath(p);
  if (parsed.style !== 'windows' || !parsed.drive) return parsed.normalized || p;
  return stripTrailing(`/mnt/${parsed.drive.toLowerCase()}${parsed.normalized.slice(2)}`, 1);
}

/** "/mnt/c/Users/me/x" -> "C:\\Users\\me\\x". Other forms are returned unchanged. */
export function wslToWindows(p: string): string {
  const parsed = parseProjectPath(p);
  if (parsed.style !== 'wsl' || !parsed.drive) return p;
  const rest = parsed.normalized.slice(`/mnt/${parsed.drive.toLowerCase()}`.length) || '/';
  return `${parsed.drive}:${rest.replace(/\//g, '\\')}`;
}

/** Where this process runs: Windows, WSL (Linux on Windows), or another POSIX system. */
export type HostKind = 'windows' | 'wsl' | 'posix';

/** Detect the host kind from the platform and environment (WSL sets WSL_DISTRO_NAME or WSL_INTEROP). */
export function hostKind(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, release: string = os.release()): HostKind {
  if (platform === 'win32') return 'windows';
  if (platform === 'linux' && (env.WSL_DISTRO_NAME || env.WSL_INTEROP || /microsoft/i.test(release))) return 'wsl';
  return 'posix';
}

/**
 * The path to use on this machine for a path given in any form:
 * - on Windows, a WSL drive path becomes C:\...; Windows paths are normalized with backslashes;
 * - on WSL, a Windows drive path becomes /mnt/c/...;
 * - elsewhere, the normalized form (a Windows path stays as it is: it cannot exist here).
 * Relative paths and ~ are resolved against `baseDir` and the home folder.
 */
export function resolveProjectPath(input: string, opts: { baseDir?: string; host?: HostKind; homeDir?: string } = {}): string {
  const host = opts.host ?? hostKind();
  const parsed = parseProjectPath(input);
  if (!parsed.given) return '';
  const homeDir = opts.homeDir ?? os.homedir();
  switch (parsed.style) {
    case 'windows':
      if (host === 'windows') return path.win32.normalize(parsed.normalized);
      if (host === 'wsl') return windowsToWsl(parsed.normalized);
      return parsed.normalized;
    case 'unc':
      return host === 'windows' ? path.win32.normalize(parsed.normalized) : parsed.normalized;
    case 'wsl':
      return host === 'windows' ? wslToWindows(parsed.normalized) : parsed.normalized;
    case 'posix':
      return host === 'windows' ? path.win32.normalize(parsed.normalized) : parsed.normalized;
    case 'relative': {
      const p = parsed.given === '~' || /^~[\\/]/.test(parsed.given) ? homeDir + parsed.given.slice(1) : parsed.given;
      const base = opts.baseDir ?? process.cwd();
      return host === 'windows' ? path.win32.resolve(base, p) : path.posix.resolve(base.replace(/\\/g, '/'), p.replace(/\\/g, '/'));
    }
  }
}

/**
 * The path as the file system knows it: symlinks followed, Windows 8.3 short names (C:\\Users\\RUNNER~1) made
 * long, the real letter case. Git and process.cwd() report paths this way, while a path typed or built from
 * os.tmpdir() may not (/var -> /private/var on macOS). Compare paths of folders on this machine with it.
 * A path that does not exist yet keeps its missing tail on top of its nearest existing parent's real path.
 */
export function realPath(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    const up = path.dirname(abs);
    return up === abs ? abs : path.join(realPath(up), path.basename(abs));
  }
}

/** True when two paths name the same folder (case-insensitive for Windows drive and UNC paths). */
export function samePath(a: string, b: string): boolean {
  const pa = parseProjectPath(a);
  const pb = parseProjectPath(b);
  const key = (p: ParsedPath) => (p.style === 'windows' || p.style === 'unc' ? p.normalized.toLowerCase() : p.normalized);
  if (key(pa) === key(pb)) return true;
  // C:/x and /mnt/c/x are the same folder seen from Windows and from WSL.
  const asWsl = (p: ParsedPath) => (p.style === 'windows' ? windowsToWsl(p.normalized).toLowerCase() : p.style === 'wsl' ? p.normalized.toLowerCase() : null);
  const wa = asWsl(pa);
  return wa !== null && wa === asWsl(pb);
}
