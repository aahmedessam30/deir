// The main clone of a linked git worktree, found from files only (no git process).
import fs from 'node:fs';
import path from 'node:path';

/**
 * The main clone of a git worktree: from a folder inside a linked worktree (".git" is a file that says
 * "gitdir: <main>/.git/worktrees/<name>"), the folder that holds the shared .git. Null for a main clone
 * or a folder outside git.
 */
export function mainCloneOf(start: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    const dotgit = path.join(dir, '.git');
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(dotgit);
    } catch {
      stat = null;
    }
    if (stat?.isDirectory()) return null;
    if (stat?.isFile()) {
      const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
      if (!m) return null;
      const gitdir = path.resolve(dir, m[1]!.trim());
      let common = gitdir;
      try {
        common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim());
      } catch {
        // no commondir file: a submodule or an old git, not a linked worktree
        return null;
      }
      return path.basename(common) === '.git' ? path.dirname(common) : null;
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

