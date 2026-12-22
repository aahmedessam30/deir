// The heavy lock: coding sessions run in parallel; the heavy step (full tests, build, Docker) runs one session
// at a time under .deir/heavy.lock. Taken atomically, says who holds it and since when, released when the run
// ends, and released by the next session when its holder died. The others wait in line.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  buildSessionBoard, DEFAULT_HEAVY, eventStore, heavyCommandIn, heavyLine, heavyLockFile, heavyStatus, joinHeavyLine, leaveHeavyLine,
  loadContext, loadProject, readHeavyLock, saveProject, releaseHeavyLock, staleReason, tryTakeHeavyLock,
} from '@deir/core';
import { CLI, deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

const DEAD_PID = 2_147_483_000;

function writeLock(root: string, rec: Record<string, unknown>): void {
  const at = new Date().toISOString();
  fs.writeFileSync(heavyLockFile(root), JSON.stringify({ label: 'other', command: 'npm test', host: os.hostname(), since: at, heartbeat_at: at, ...rec }));
}

describe('heavy lock: which commands are heavy', () => {
  const h = (c: string) => heavyCommandIn(c, DEFAULT_HEAVY);
  it('full suites, builds and Docker are heavy, also inside a chain or a container', () => {
    assert.equal(h('composer test'), 'composer test');
    assert.equal(h('composer test:serial'), 'composer test:serial');
    assert.equal(h('npm run lint && npm run build'), 'npm run build');
    assert.equal(h('MSYS_NO_PATHCONV=1 docker exec -w /tmp/abc app-php composer test'), 'composer test');
    assert.equal(h('./vendor/bin/pest --parallel'), 'vendor/bin/pest');
    assert.equal(h('docker compose up -d'), 'docker compose up');
    assert.equal(h('npx playwright test'), 'npx playwright test');
  });
  it('targeted runs, lint and typecheck are not; nor a run already under the lock', () => {
    assert.equal(h('composer test:file -- tests/Feature/OrderTest.php'), null);
    assert.equal(h('php artisan test --filter=OrderTest'), null);
    assert.equal(h('npx vitest --run src/lib/money.test.ts'), null);
    assert.equal(h('npm test -- src/a.spec.tsx'), null);
    assert.equal(h('npm run lint'), null);
    assert.equal(h('npx tsc --noEmit'), null);
    assert.equal(h('deir heavy run -- npm test'), null);
    assert.equal(h('"C:/node.exe" "C:/deir/main.js" heavy run -- "npm run build && npm test"'), null);
    assert.equal(heavyCommandIn('npm test', []), null, 'an empty list switches it off');
  });
});

describe('heavy lock: take, hold, release, take over a dead one, wait in line', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'heavy', ['--no-githooks']);
  });
  after(() => sb.cleanup());

  it('is taken atomically and says who holds it and since when; only its taker releases it', () => {
    const r = tryTakeHeavyLock(repo, { label: 'checkout', feature: 'checkout', branch: 'deir/checkout', sha: 'abc1234', command: 'composer test', by: 'agent' });
    assert.equal(r.ok, true);
    const held = readHeavyLock(repo);
    assert.equal(held?.label, 'checkout');
    assert.equal(held?.sha, 'abc1234');
    assert.equal(held?.pid, process.pid);
    assert.ok(held?.since);
    assert.equal(held?.stale, undefined);
    const again = tryTakeHeavyLock(repo, { label: 'search', command: 'npm run build' });
    assert.equal(again.ok, false, 'a second taker waits');
    if (!again.ok) assert.equal(again.holder.label, 'checkout');
    assert.equal(releaseHeavyLock(repo, { pid: DEAD_PID }), null, 'not released by someone else');
    assert.equal(releaseHeavyLock(repo)?.label, 'checkout');
    assert.equal(readHeavyLock(repo), null);
    const types = eventStore(repo).list().map((e) => e.type);
    assert.ok(types.includes('heavy.taken') && types.includes('heavy.released'));
  });

  it('a dead holder is released by the next taker, with the reason recorded', () => {
    writeLock(repo, { pid: DEAD_PID, label: 'crashed' });
    assert.equal(readHeavyLock(repo)?.stale, 'its process ended');
    let r = tryTakeHeavyLock(repo, { label: 'next', command: 'npm test' });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.tookOver?.label, 'crashed');
    const ev = eventStore(repo).list().filter((e) => e.type === 'heavy.released').pop();
    assert.equal((ev?.data as { auto?: boolean }).auto, true);
    releaseHeavyLock(repo);
    // Another machine (or a reused process id): the heartbeat decides.
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    writeLock(repo, { pid: process.pid, host: 'other-machine', since: old, heartbeat_at: old });
    assert.match(staleReason(readHeavyLock(repo)!) ?? '', /no heartbeat for 10 min/);
    r = tryTakeHeavyLock(repo, { label: 'next', command: 'npm test' });
    assert.equal(r.ok, true);
    releaseHeavyLock(repo);
    // A lock Deir cannot read (another tool's, e.g. "PF deir/x abc123 2026-12-10T14:01") is never taken over by itself.
    fs.writeFileSync(heavyLockFile(repo), 'PF deir/x abc123 2026-12-10T14:01:15');
    fs.utimesSync(heavyLockFile(repo), new Date(0), new Date(0));
    r = tryTakeHeavyLock(repo, { label: 'next', command: 'npm test' });
    assert.equal(r.ok, false);
    assert.equal(releaseHeavyLock(repo, { force: true })?.label, 'unknown');
  });

  it('waiters line up first come, first served; dead ones leave the line', () => {
    joinHeavyLine(repo, { label: 'first', command: 'npm test', since: '2026-01-01T00:00:00.000Z' });
    joinHeavyLine(repo, { label: 'ghost', command: 'npm test', pid: DEAD_PID });
    const line = heavyLine(repo);
    assert.deepEqual(line.map((w) => w.label), ['first']);
    leaveHeavyLine(repo);
    assert.equal(heavyLine(repo).length, 0);
  });

  it('deir heavy run holds the lock for the command and releases it after, green or red', () => {
    const r = deir(sb, ['heavy', 'run', '--', `node -e "const l=require('fs').readFileSync('.deir/heavy.lock','utf8'); console.log('HELD', JSON.parse(l).label); process.exit(3)"`], { cwd: repo });
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stdout, /HELD main/);
    assert.match(r.stdout, /Heavy lock released \(exit 3\)/);
    assert.equal(readHeavyLock(repo), null);
  });

  it('a busy lock: --no-wait answers 75; a waiting run starts when the holder dies', async () => {
    writeLock(repo, { pid: process.pid, label: 'checkout' });
    let r = deir(sb, ['heavy', 'run', '--no-wait', '--', 'node -e 1'], { cwd: repo });
    assert.equal(r.status, 75);
    assert.match(r.stdout, /Busy: the heavy lock is held by checkout/);
    r = deir(sb, ['heavy', 'status', '--json'], { cwd: repo });
    assert.equal(JSON.parse(r.stdout).holder.label, 'checkout');
    // A holder that dies without releasing once the run says it waits: the waiting run takes over.
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)']);
    writeLock(repo, { pid: holder.pid, label: 'short-lived' });
    const started = Date.now();
    r = await new Promise((resolve) => {
      const c = spawn(process.execPath, [CLI, 'heavy', 'run', '--', 'node -e 1'], { cwd: repo, env: sb.env });
      let stdout = '';
      c.stdout.on('data', (d) => {
        stdout += String(d);
        if (/Waiting: /.test(stdout) && holder.exitCode === null) setTimeout(() => holder.kill(), 1500);
      });
      c.on('exit', (code) => resolve({ status: code ?? -1, stdout, stderr: '' }));
    });
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /Waiting: the heavy lock is held by short-lived/);
    assert.match(r.stdout, /The heavy lock of short-lived .* was released: its process ended/);
    assert.ok(Date.now() - started >= 1500, 'it waited for the holder');
    assert.equal(heavyStatus(repo).holder, null);
  });

  it('release by hand is the human\'s: an agent is refused', () => {
    writeLock(repo, { pid: process.pid, label: 'stuck' });
    let r = deir(sb, ['heavy', 'release'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /never takes away a lock it did not take/);
    r = deir(sb, ['heavy', 'release'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Released the heavy lock of stuck/);
    assert.equal(readHeavyLock(repo), null);
  });

  it('the guard stops a heavy command an agent runs without the lock, and lets the rest through', () => {
    let r = hook(sb, 'pre-tool-use', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm run build' } }, repo);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /heavy run -- npm run build/);
    r = hook(sb, 'pre-tool-use', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm run lint && npm test' } }, repo);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /heavy run -- "npm run lint && npm test"/);
    r = hook(sb, 'pre-tool-use', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm run lint' } }, repo);
    assert.equal(r.status, 0, r.stderr);
    // A project can name its own heavy commands, or none.
    fs.appendFileSync(path.join(repo, '.deir', 'project.yaml'), 'heavy: []\n');
    r = hook(sb, 'pre-tool-use', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm run build' } }, repo);
    assert.equal(r.status, 0, r.stderr);
  });

  it('the sessions board shows the holder and who waits, on their session cards', () => {
    hook(sb, 'session-start', { session_id: 'horus-h', source: 'startup' }, repo);
    tryTakeHeavyLock(repo, { label: 'main', session: 'horus-h', command: 'npm test' });
    joinHeavyLine(repo, { label: 'search', command: 'npm run build' });
    const b = buildSessionBoard(loadContext(repo).project, { home: sb.deirHome, prLookup: () => null });
    assert.equal(b.heavy.holder?.label, 'main');
    assert.deepEqual(b.heavy.waiting.map((w) => w.label), ['search']);
    assert.equal(b.cards.find((c) => c.id === 'horus-h')?.heavy, 'holds');
    assert.ok(!('queue' in b), 'no RAM queue any more');
    leaveHeavyLine(repo);
    releaseHeavyLock(repo);
  });
});

describe('heavy lock: one lock shared with the repo\'s own flow (project.yaml heavy_lock)', () => {
  let sb: Sandbox;
  let repo: string;
  let shared: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'heavy-shared', ['--no-githooks']);
    shared = path.join(sb.dir, '.heavy-suite-api.lock');
    saveProject({ ...loadProject(repo), heavy_lock: shared });
  });
  after(() => sb.cleanup());

  it('a lock the repo flow made by hand holds Deir back, and Deir never takes it over by itself', () => {
    fs.writeFileSync(shared, 'Sam Carter gate\n');
    const r = tryTakeHeavyLock(repo, { label: 'checkout', command: 'npm test' }, Date.now() + 3_600_000);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.holder.label, 'repo lock: Sam Carter gate');
      assert.equal(r.holder.file, shared);
      assert.equal(r.holder.stale, undefined, 'never dead by age');
    }
    assert.equal(fs.existsSync(heavyLockFile(repo)), false, 'Deir did not take its own half');
    fs.rmSync(shared);
  });

  it('Deir takes the repo file too while it runs, so the repo flow waits; releasing frees both', () => {
    const r = tryTakeHeavyLock(repo, { label: 'checkout', command: 'npm test' });
    assert.equal(r.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(shared, 'utf8')).label, 'checkout');
    assert.throws(() => fs.openSync(shared, 'wx'), /EEXIST/, 'the repo flow\'s New-Item -ErrorAction Stop fails');
    assert.equal(releaseHeavyLock(repo)?.label, 'checkout');
    assert.equal(fs.existsSync(shared), false);
    assert.equal(fs.existsSync(heavyLockFile(repo)), false);
  });

  it('a dead Deir record in the repo file is taken over; a human release frees a hand-made one', () => {
    const at = new Date().toISOString();
    fs.writeFileSync(shared, JSON.stringify({ label: 'crashed', command: 'npm test', pid: DEAD_PID, host: os.hostname(), since: at, heartbeat_at: at }));
    const r = tryTakeHeavyLock(repo, { label: 'next', command: 'npm test' });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.tookOver?.label, 'crashed');
    releaseHeavyLock(repo);
    fs.writeFileSync(shared, 'stuck\n');
    assert.equal(releaseHeavyLock(repo), null, 'an agent run does not free it');
    assert.ok(fs.existsSync(shared));
    assert.equal(releaseHeavyLock(repo, { force: true })?.label, 'repo lock: stuck');
    assert.equal(fs.existsSync(shared), false);
  });
});
