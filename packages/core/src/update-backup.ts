// The copy Deir keeps of a project's files before it brings them up to date (the Updates page and "deir sync
// --all"): DEIR_HOME/backups/updates/<time>-<project>/, with the files under files/ and what was going to change
// in changes.json. The newest ones are kept.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { asArray, asRecord } from './util/coerce.js';
import { nowIso, readJson, writeJson } from './util/fs.js';

const KEEP = 200;

export function updateBackupsDir(home: string): string {
  return path.join(home, 'backups', 'updates');
}

function copyAside(root: string, dir: string, changes: { path: string }[]): void {
  for (const { path: rel } of changes) {
    const from = path.join(root, ...rel.split('/'));
    const to = path.join(dir, 'files', ...rel.split('/'));
    if (fs.existsSync(from) && !fs.existsSync(to)) fs.cpSync(from, to, { recursive: true });
  }
}

/** More files that are about to change in the same update; one that is kept already stays as it was first. */
export function addToBackup(dir: string, root: string, changes: { path: string; kind: string }[]): void {
  copyAside(root, dir, changes);
  const file = path.join(dir, 'changes.json');
  const about = asRecord(readJson(file, {}));
  writeJson(file, { ...about, changes: [...asArray(about.changes), ...changes] });
}

/** Copy the files about to change (and this clone's git exclude list) aside; returns the backup's folder. */
export function backupBeforeUpdate(home: string, project: { root: string; org: string | null; id: string }, changes: { path: string; kind: string }[]): string {
  const at = nowIso();
  const base = updateBackupsDir(home);
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, `${at.replace(/[:.]/g, '-')}-${project.org ?? 'standalone'}-${project.id}-`));
  copyAside(project.root, dir, changes);
  const common = git(project.root, ['rev-parse', '--git-common-dir']);
  const exclude = common.status === 0 && common.stdout ? path.join(path.resolve(project.root, common.stdout), 'info', 'exclude') : '';
  if (exclude && fs.existsSync(exclude)) fs.copyFileSync(exclude, path.join(dir, 'git-info-exclude'));
  writeJson(path.join(dir, 'changes.json'), { project: project.id, org: project.org, root: project.root, at, changes });
  // The names start with the time, so they sort oldest first.
  for (const old of fs.readdirSync(base).sort().slice(0, -KEEP)) fs.rmSync(path.join(base, old), { recursive: true, force: true });
  return dir;
}
