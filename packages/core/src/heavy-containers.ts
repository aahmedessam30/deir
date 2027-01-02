// The containers a heavy run left running. "docker compose up -d" ends at once and frees the heavy lock while its
// containers keep using memory, so Deir writes down which ones a run started and for whom, and tells the other
// sessions of the project. It only tells: nobody waits for them, and nobody stops them but their own session.
import { execSync } from 'node:child_process';
import path from 'node:path';
import type { HeavyWho } from './heavy-lock.js';
import { realPath, samePath } from './ospath.js';
import { projectPaths } from './paths.js';
import { readJson, writeJson } from './util/fs.js';

export interface RunningContainer {
  id: string;
  name: string;
  /** The folder of its compose file, when it has one. */
  folder?: string;
}

export interface HeavyContainer extends Pick<HeavyWho, 'label' | 'session'> {
  id: string;
  name: string;
  since: string;
}

const file = (root: string) => path.join(projectPaths(root).local, 'heavy-containers.json');

/** The containers running on this computer; null when Docker does not answer. */
export function runningContainers(): RunningContainer[] | null {
  try {
    // Only the fields needed: for "{{json .}}" Docker works out every container's size on disk, which takes too long.
    const out = execSync('docker ps --no-trunc --format "{{.ID}}|{{.Names}}|{{.Labels}}"', { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return out.split(/\r?\n/).filter(Boolean).map((line) => {
      const [id = '', name = '', ...labels] = line.split('|');
      const folder = /(?:^|,)com\.docker\.compose\.project\.working_dir=([^,]*)/.exec(labels.join('|'))?.[1];
      return { id, name, ...(folder ? { folder } : {}) };
    });
  } catch {
    return null;
  }
}

/** Only a command that names Docker is followed: another project may start containers during a long test run. */
export const startsContainers = (command: string): boolean => /\bdocker(-compose)?\b/i.test(command);

const inside = (dir: string, folder: string): boolean => {
  const top = realPath(dir);
  for (let at = realPath(folder); ; at = path.dirname(at)) {
    if (samePath(at, top)) return true;
    if (at === path.dirname(at)) return false;
  }
};

/** Write down what a run in `cwd` started: what runs now and did not before, without another project's. */
export function noteHeavyContainers(root: string, who: HeavyWho, cwd: string, before: RunningContainer[]): void {
  const known = new Set(before.map((c) => c.id));
  const started = (runningContainers() ?? []).filter((c) => !known.has(c.id) && (!c.folder || inside(root, c.folder) || inside(cwd, c.folder)));
  if (!started.length) return;
  const since = new Date().toISOString();
  const mine = started.map(({ id, name }): HeavyContainer => ({ id, name, label: who.label, ...(who.session ? { session: who.session } : {}), since }));
  writeJson(file(root), [...heavyContainers(root), ...mine]);
}

/** The containers heavy runs of this project started that still run. */
export function heavyContainers(root: string): HeavyContainer[] {
  const noted = readJson(file(root), []) as HeavyContainer[];
  if (!Array.isArray(noted) || !noted.length) return [];
  const up = new Set(runningContainers()?.map((c) => c.id));
  return noted.filter((c) => up.has(c.id));
}

/** The ones another session started. */
export function othersContainers(root: string, who: HeavyWho): HeavyContainer[] {
  return heavyContainers(root).filter((c) => (c.session && who.session ? c.session !== who.session : c.label !== who.label));
}
