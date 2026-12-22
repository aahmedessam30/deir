// Content hashes for skills: a folder hash that ignores line-ending differences, so the same skill
// hashes the same on Windows and Linux.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['.git', 'node_modules']);

/** Every file under `dir`, as sorted forward-slash relative paths. Follows symlinks. */
export function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(d, e.name);
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        continue; // broken symlink
      }
      if (st.isDirectory()) walk(p);
      else out.push(path.relative(dir, p).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/** sha256 of a string. */
export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** sha256 over the relative paths and normalized contents of every file in a folder (or of one file). */
export function hashPath(target: string): { sha256: string; files: number } {
  const h = crypto.createHash('sha256');
  const st = fs.statSync(target);
  const root = st.isDirectory() ? target : path.dirname(target);
  const files = st.isDirectory() ? listFilesRecursive(target) : [path.basename(target)];
  for (const rel of files) {
    h.update(rel + '\0');
    h.update(fs.readFileSync(path.join(root, rel)).toString('utf8').replace(/\r\n/g, '\n'));
    h.update('\0');
  }
  return { sha256: h.digest('hex'), files: files.length };
}
