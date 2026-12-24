// Finding an installed program (on the PATH, then in the folders its installer uses), starting it and stopping it.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
const plain = (name: string) => (windows ? name.toLowerCase() : name);

/**
 * The file of a command, or null when it is not installed. `more`: folders looked at after the PATH. `listed`: the
 * folders read so far; pass one map when looking for several commands, so each folder is read only once.
 */
export function findCommand(command: string, env: NodeJS.ProcessEnv = process.env, more: string[] = [], listed = new Map<string, Set<string>>()): string | null {
  const exts = windows ? (env.PATHEXT ?? env.Pathext ?? '.EXE;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase()) : [''];
  for (const dir of [...(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean), ...more]) {
    if (!listed.has(dir)) listed.set(dir, names(dir));
    for (const ext of exts) {
      const file = path.join(dir, `${command}${ext}`);
      if (listed.get(dir)!.has(plain(`${command}${ext}`)) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  return null;
}

function names(dir: string): Set<string> {
  try {
    return new Set(fs.readdirSync(dir).map(plain));
  } catch {
    return new Set(); // the PATH often names folders that are not there
  }
}

/**
 * Start a program with no window and its input, output and errors piped. A .cmd (Windows) goes through the shell, so
 * its arguments must be plain: one that is not is refused. `group`: its own process group (macOS, Linux), so
 * stopTree reaches everything it started.
 */
export function startCommand(file: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; group?: boolean }): ChildProcessWithoutNullStreams {
  const viaShell = /\.(?:cmd|bat)$/i.test(file);
  if (viaShell && [file, ...args].some((a) => /["%!^&|<>\r\n]/.test(a))) throw new Error('unsafe argument');
  const options = { cwd: opts.cwd, windowsHide: true, detached: opts.group === true && !windows, ...(opts.env ? { env: opts.env } : {}) };
  return viaShell ? spawn([file, ...args].map((a) => `"${a}"`).join(' '), { ...options, shell: true }) : spawn(file, args, options);
}

/** Stop a program started with startCommand, and what it started. */
export function stopTree(child: ChildProcessWithoutNullStreams, group = false): void {
  if (!child.pid) return;
  if (windows) execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => undefined);
  else if (!group) child.kill();
  else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL'); // the group is gone already
    }
  }
}
