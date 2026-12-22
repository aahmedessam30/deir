// The heavy lock: coding sessions run in parallel without a limit, but the heavy step (a full test run,
// a build, Docker, Playwright, the full gate) runs one session at a time, and the others wait their turn.
//
// The design is the one a team runs on a shared laptop (<projects>/.heavy-<repo>.lock), plus what it
// lacked:
//   - the lock is a file, taken atomically: creating it fails when it exists (here .deir/heavy.lock, shared by
//     the project's worktrees);
//   - it says who holds it (session, feature, branch, commit) and since when;
//   - it is held for the whole heavy run and never while reading or writing code: "deir heavy run -- <cmd>"
//     takes it, runs the command and releases it when the command ends, green or red;
//   - nobody deletes a lock they did not take. New here: a dead holder releases itself. The holder writes a
//     heartbeat every 30 seconds; when its process is gone (same machine) or the heartbeat stopped for two
//     minutes, the next session takes the lock over and the release is recorded with the reason;
//   - the sessions waiting are listed (.deir/heavy-waiters/), first come first served;
//   - one lock, not two: when the repo's own flow already has a lock file (project.yaml "heavy_lock", e.g.
//     D:/work/.heavy-suite-api.lock), Deir takes that same file too and waits while anyone holds it, so a
//     session on the repo's own flow and a Deir session never run heavy steps at the same time.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eventStore } from './events.js';
import { projectPaths } from './paths.js';
import { loadProject } from './project.js';

/** Who holds or waits for the lock. */
export interface HeavyWho {
  /** A short name for the board: the feature, else the branch, else "terminal". */
  label: string;
  session?: string;
  feature?: string;
  branch?: string;
  sha?: string;
  /** "agent" when an agent session runs it, "human" from a terminal. */
  by?: 'agent' | 'human';
}

export interface HeavyRecord extends HeavyWho {
  command: string;
  pid: number;
  host: string;
  since: string;
  heartbeat_at: string;
}

export interface HeavyHolder extends HeavyRecord {
  /** Why the lock is dead (its process ended, no heartbeat), when it is. */
  stale?: string;
  /** The repo's own lock file, when that is what holds the lock (project.yaml "heavy_lock"). */
  file?: string;
}

export interface HeavyStatus {
  holder: (HeavyHolder & { kind: HeavyKind }) | null;
  /** Live waiters, first in line first. */
  waiting: (HeavyRecord & { kind: HeavyKind })[];
}

/** The holder and every waiter refresh their heartbeat this often. */
export const HEAVY_HEARTBEAT_MS = 30_000;
/** A record whose heartbeat is older than this is dead, whatever its process looks like. */
export const HEAVY_STALE_MS = 120_000;

/**
 * The heavy commands when a project names none (project.yaml "heavy:"). A command matches when it holds one
 * of these as whole words; a targeted run (a test file, --filter, -t, --grep) does not.
 */
export const DEFAULT_HEAVY: readonly string[] = [
  'composer test', 'composer test:serial', 'php artisan test', 'vendor/bin/pest', 'vendor/bin/phpunit',
  'npm test', 'npm run test', 'npm run test:run', 'npm run build', 'npm run e2e', 'npm run test:e2e', 'npm run test:visual',
  'pnpm test', 'pnpm run test', 'pnpm build', 'pnpm run build', 'yarn test', 'yarn build', 'bun test', 'bun run build',
  'npx vitest run', 'npx vitest --run', 'npx playwright test', 'npx next build', 'next build', 'vite build',
  'docker compose up', 'docker-compose up', 'docker compose build', 'docker build',
  'pytest', 'go test', 'cargo test', 'cargo build', 'mvn test', 'mvn verify', 'gradle test', './gradlew test', 'dotnet test',
];

export function heavyLockFile(root: string): string {
  return path.join(projectPaths(root).dir, 'heavy.lock');
}

/** The repo's own lock file that Deir shares (project.yaml "heavy_lock"), or null when the repo has none. */
export function sharedHeavyLockFile(root: string): string | null {
  try {
    return loadProject(root).heavy_lock ?? null;
  } catch {
    return null;
  }
}

/** The files that make the lock: Deir's own, then the repo's shared one. */
function lockFiles(root: string): string[] {
  const shared = sharedHeavyLockFile(root);
  return [heavyLockFile(root), ...(shared ? [shared] : [])];
}

function waitersDir(root: string): string {
  return path.join(projectPaths(root).dir, 'heavy-waiters');
}

/** True when a process with this id runs on this machine. */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Why a record is dead, or null while it is alive. */
export function staleReason(rec: Pick<HeavyRecord, 'pid' | 'host' | 'heartbeat_at'>, now = Date.now()): string | null {
  if (rec.host === os.hostname() && !pidAlive(rec.pid)) return 'its process ended';
  const beat = Date.parse(rec.heartbeat_at);
  if (!Number.isFinite(beat) || now - beat > HEAVY_STALE_MS) {
    return `no heartbeat for ${Math.max(2, Math.round((now - (Number.isFinite(beat) ? beat : 0)) / 60_000))} min`;
  }
  return null;
}

function parseRecord(text: string): HeavyRecord | null {
  try {
    const r = JSON.parse(text) as Partial<HeavyRecord>;
    if (typeof r.pid !== 'number' || typeof r.since !== 'string' || typeof r.label !== 'string') return null;
    return {
      label: r.label, command: String(r.command ?? ''), pid: r.pid, host: String(r.host ?? ''), since: r.since,
      heartbeat_at: typeof r.heartbeat_at === 'string' ? r.heartbeat_at : r.since,
      ...(r.session ? { session: String(r.session) } : {}), ...(r.feature ? { feature: String(r.feature) } : {}),
      ...(r.branch ? { branch: String(r.branch) } : {}), ...(r.sha ? { sha: String(r.sha) } : {}),
      ...(r.by === 'agent' || r.by === 'human' ? { by: r.by } : {}),
    };
  } catch {
    return null;
  }
}

/** One lock file as it is: null when free. A file being written (or not Deir's) counts as held until released. */
function readLockFile(file: string, now: number, shared: boolean): HeavyHolder | null {
  let text: string;
  let mtime: number;
  try {
    text = fs.readFileSync(file, 'utf8');
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const parsed = parseRecord(text);
  const at = (t: number) => new Date(t).toISOString();
  // A file Deir cannot read (the repo flow's own lock, another tool's, or one being written) is held, and never
  // taken over by itself: the human releases it ("deir heavy release").
  if (!parsed) {
    const who = text.trim().split(/\r?\n/)[0]?.slice(0, 60);
    const label = shared ? `repo lock${who ? `: ${who}` : ` ${path.basename(file)}`}` : 'unknown';
    return { label, command: '', pid: -1, host: '', since: at(mtime), heartbeat_at: at(now), ...(shared ? { file } : {}) };
  }
  const stale = staleReason(parsed, now);
  return { ...parsed, ...(stale ? { stale } : {}), ...(shared ? { file } : {}) };
}

/** The lock as it is: null when free. Deir's own file first, then the repo's shared one. */
export function readHeavyLock(root: string, now = Date.now()): HeavyHolder | null {
  const files = lockFiles(root);
  for (const [i, f] of files.entries()) {
    const h = readLockFile(f, now, i > 0);
    if (h) return h;
  }
  return null;
}

function writeAtomic(file: string, rec: HeavyRecord): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** What a heavy command does, for the board: tests, a build, containers, browser tests, or a full gate (several). */
export type HeavyKind = 'gate' | 'tests' | 'build' | 'containers' | 'browser' | 'other';

export function heavyKind(command: string): HeavyKind {
  const c = command.toLowerCase();
  const kinds = new Set<HeavyKind>();
  if (/\bgate\b|tests\.yml/.test(c)) kinds.add('gate');
  if (/playwright|e2e|test:visual|cypress/.test(c)) kinds.add('browser');
  if (/\b(?:test|tests|pest|phpunit|vitest|jest|pytest)\b|test:serial|test:run/.test(c.replace(/playwright test/g, ''))) kinds.add('tests');
  if (/\bbuild\b|prebuild/.test(c) && !/docker (?:compose )?build/.test(c)) kinds.add('build');
  if (/docker|compose up/.test(c)) kinds.add('containers');
  if (kinds.has('gate') || [...kinds].filter((k) => k !== 'containers').length > 1) return 'gate';
  return [...kinds][0] ?? 'other';
}

export type TakeResult = { ok: true; lock: HeavyRecord; tookOver?: HeavyHolder } | { ok: false; holder: HeavyHolder };

type FileTake = { ok: true; tookOver?: HeavyHolder } | { ok: false; holder: HeavyHolder };

/** Create one lock file atomically, moving a dead holder's aside first. */
function takeLockFile(file: string, rec: HeavyRecord, now: number, shared: boolean): FileTake {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let tookOver: HeavyHolder | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = fs.openSync(file, 'wx');
      try {
        fs.writeSync(fd, JSON.stringify(rec, null, 2) + '\n');
      } finally {
        fs.closeSync(fd);
      }
      return { ok: true, ...(tookOver ? { tookOver } : {}) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const cur = readLockFile(file, now, shared);
    if (!cur) continue;
    if (!cur.stale) return { ok: false, holder: cur };
    // A dead holder: move its file aside (only one taker wins the rename), then take it.
    const aside = `${file}.dead-${process.pid}-${now}`;
    try {
      fs.renameSync(file, aside);
    } catch {
      continue;
    }
    fs.rmSync(aside, { force: true });
    tookOver = cur;
  }
  const holder = readLockFile(file, now, shared);
  return holder ? { ok: false, holder } : takeLockFile(file, rec, now, shared);
}

/** True when this lock file holds this process's record. */
function isOurs(file: string, pid: number): boolean {
  try {
    const r = parseRecord(fs.readFileSync(file, 'utf8'));
    return !!r && r.pid === pid && r.host === os.hostname();
  } catch {
    return false;
  }
}

/**
 * Take the lock now if it is free (or dead); never waits. With a shared repo lock (project.yaml "heavy_lock"),
 * that file is taken first and Deir's own second, so the repo's own flow sees the run and waits for it too.
 */
export function tryTakeHeavyLock(root: string, who: HeavyWho & { command: string; pid?: number }, now = Date.now(), waitedSince?: string): TakeResult {
  const at = new Date(now).toISOString();
  const rec: HeavyRecord = { ...who, pid: who.pid ?? process.pid, host: os.hostname(), since: at, heartbeat_at: at };
  const [own, shared] = lockFiles(root);
  const tookOver: HeavyHolder[] = [];
  if (shared) {
    const s = takeLockFile(shared, rec, now, true);
    if (!s.ok) return { ok: false, holder: s.holder };
    if (s.tookOver) tookOver.push(s.tookOver);
  }
  const o = takeLockFile(own!, rec, now, false);
  if (!o.ok) {
    if (shared && isOurs(shared, rec.pid)) fs.rmSync(shared, { force: true });
    return { ok: false, holder: o.holder };
  }
  if (o.tookOver) tookOver.unshift(o.tookOver);
  for (const cur of tookOver) {
    eventStore(root).append({
      type: 'heavy.released', actor: 'deir', ...(cur.feature ? { feature: cur.feature } : {}), ...(cur.session ? { session: cur.session } : {}),
      data: { label: cur.label, auto: true, reason: cur.stale },
    });
  }
  eventStore(root).append({
    type: 'heavy.taken', actor: who.by === 'human' ? 'human' : 'deir', ...(who.feature ? { feature: who.feature } : {}),
    ...(who.session ? { session: who.session } : {}),
    data: { label: who.label, command: who.command, kind: heavyKind(who.command), ...(waitedSince ? { waited_since: waitedSince } : {}), ...(shared ? { shared } : {}) },
  });
  return { ok: true, lock: rec, ...(tookOver[0] ? { tookOver: tookOver[0] } : {}) };
}

/** The holder's heartbeat. False when the lock is no longer this process's. */
export function beatHeavyLock(root: string, pid = process.pid, now = Date.now()): boolean {
  const [own, shared] = lockFiles(root);
  const cur = readLockFile(own!, now, false);
  if (!cur || cur.pid !== pid || cur.host !== os.hostname()) return false;
  const { stale: _stale, file: _file, ...rec } = cur;
  const beat = { ...rec, heartbeat_at: new Date(now).toISOString() };
  writeAtomic(own!, beat);
  if (shared && isOurs(shared, pid)) writeAtomic(shared, beat);
  return true;
}

/**
 * Release the lock. Without force, only the process that took it can (the team's rule: never delete a lock you did
 * not create); force is for the human ("deir heavy release"), and also frees the repo's shared lock file.
 * Returns the record released, or null.
 */
export function releaseHeavyLock(root: string, opts: { pid?: number; force?: boolean; by?: string } = {}): HeavyHolder | null {
  const cur = readHeavyLock(root);
  if (!cur) return null;
  const pid = opts.pid ?? process.pid;
  if (!opts.force && (cur.pid !== pid || cur.host !== os.hostname())) return null;
  const [own, shared] = lockFiles(root);
  fs.rmSync(own!, { force: true });
  if (shared && (opts.force || isOurs(shared, pid))) fs.rmSync(shared, { force: true });
  eventStore(root).append({
    type: 'heavy.released', actor: opts.by ?? 'deir', ...(cur.feature ? { feature: cur.feature } : {}), ...(cur.session ? { session: cur.session } : {}),
    data: { label: cur.label, ...(opts.force ? { forced: true } : {}) },
  });
  return cur;
}

// ---------- the waiting line ----------

function waiterFile(root: string, pid: number): string {
  return path.join(waitersDir(root), `${os.hostname().replace(/[^\w.-]/g, '_')}-${pid}.json`);
}

/** Join the line (or refresh the heartbeat of this process's place in it). */
export function joinHeavyLine(root: string, who: HeavyWho & { command: string; pid?: number; since?: string }, now = Date.now()): HeavyRecord {
  const pid = who.pid ?? process.pid;
  const file = waiterFile(root, pid);
  const prev = fs.existsSync(file) ? parseRecord(fs.readFileSync(file, 'utf8')) : null;
  const at = new Date(now).toISOString();
  const rec: HeavyRecord = { ...who, pid, host: os.hostname(), since: prev?.since ?? who.since ?? at, heartbeat_at: at };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, rec);
  return rec;
}

export function leaveHeavyLine(root: string, pid = process.pid): void {
  fs.rmSync(waiterFile(root, pid), { force: true });
}

/** The live waiters, first in line first. Dead ones (process gone, no heartbeat) are taken out of the line. */
export function heavyLine(root: string, now = Date.now()): HeavyRecord[] {
  const dir = waitersDir(root);
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const live: HeavyRecord[] = [];
  for (const n of names) {
    const file = path.join(dir, n);
    let rec: HeavyRecord | null = null;
    try {
      rec = parseRecord(fs.readFileSync(file, 'utf8'));
    } catch {
      rec = null;
    }
    if (!rec || staleReason(rec, now)) {
      fs.rmSync(file, { force: true });
      continue;
    }
    live.push(rec);
  }
  return live.sort((a, b) => a.since.localeCompare(b.since) || a.pid - b.pid);
}

export function heavyStatus(root: string, now = Date.now()): HeavyStatus {
  const holder = readHeavyLock(root, now);
  return {
    holder: holder ? { ...holder, kind: heavyKind(holder.command) } : null,
    waiting: heavyLine(root, now).map((w) => ({ ...w, kind: heavyKind(w.command) })),
  };
}

// ---------- which commands are heavy ----------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A targeted run: one test file, a filter, a grep. These run without the lock. */
const TARGETED = /(?:^|\s)(?:--filter[=\s]|-t\s|--grep[=\s]|--testNamePattern[=\s]|-k\s)|\S+(?:\.(?:test|spec)\.[cm]?[jt]sx?|Test\.php|_test\.(?:go|py)|\/test_\w+\.py)(?:\s|$|:)/;

/**
 * The heavy command in a shell line, or null. A line that already runs under "deir heavy run" is not heavy;
 * nor is a targeted run of the same tool.
 */
export function heavyCommandIn(command: string, patterns: readonly string[]): string | null {
  if (!patterns.length || /\bheavy\s+run\b/.test(command)) return null;
  const parts = command.split(/&&|\|\||[;|\n]/);
  for (const raw of parts) {
    const part = raw.replace(/\s+/g, ' ').trim();
    if (!part) continue;
    for (const p of patterns) {
      const m = new RegExp(`(?:^|[\\s/"'(])${escapeRe(p.trim())}(?=$|[\\s"')])`).exec(part);
      if (!m) continue;
      const rest = part.slice(m.index + m[0].length);
      if (TARGETED.test(rest)) continue;
      return p.trim();
    }
  }
  return null;
}

/** The project's heavy commands: its own list, else the defaults. */
export function heavyPatterns(project: { heavy?: string[] }): readonly string[] {
  return project.heavy ?? DEFAULT_HEAVY;
}

/** Branch and short commit of a directory, for the lock record. */
export function gitHead(dir: string): { branch?: string; sha?: string } {
  const run = (args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    } catch {
      return '';
    }
  };
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD']);
  const sha = run(['rev-parse', '--short', 'HEAD']);
  return { ...(branch && branch !== 'HEAD' ? { branch } : {}), ...(sha ? { sha } : {}) };
}
