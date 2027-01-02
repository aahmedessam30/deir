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
  loadContext, loadProject, readHeavyLock, saveProject, releaseHeavyLock, sessionContext, staleReason, tryTakeHeavyLock,
} from '@deir/core';
import { CLI, deir, git, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const DEAD_PID = 2_147_483_000;

function writeLock(root: string, rec: Record<string, unknown>): void {
  const at = new Date().toISOString();
  fs.writeFileSync(heavyLockFile(root), JSON.stringify({ label: 'other', command: 'npm test', host: os.hostname(), since: at, heartbeat_at: at, ...rec }));
}

describe('heavy lock: which commands are heavy', () => {
  it('full suites, builds and Docker are heavy, also inside a chain or a container; targeted runs, lint, typecheck and runs already under the lock are not', () => {
    // [command, the heavy part found, or null]
    const cases: [string, string | null][] = [
      ['composer test', 'composer test'],
      ['composer test:serial', 'composer test:serial'],
      ['npm run lint && npm run build', 'npm run build'],
      ['MSYS_NO_PATHCONV=1 docker exec -w /tmp/abc app-php composer test', 'composer test'],
      ['./vendor/bin/pest --parallel', 'vendor/bin/pest'],
      ['docker compose up -d', 'docker compose up'],
      ['npx playwright test', 'npx playwright test'],
      ['composer test:file -- tests/Feature/OrderTest.php', null],
      ['php artisan test --filter=OrderTest', null],
      ['npx vitest --run src/lib/money.test.ts', null],
      ['npm test -- src/a.spec.tsx', null],
      ['npm run lint', null],
      ['npx tsc --noEmit', null],
      ['deir heavy run -- npm test', null],
      ['"C:/node.exe" "C:/deir/main.js" heavy run -- "npm run build && npm test"', null],
    ];
    for (const [cmd, heavy] of cases) assert.equal(heavyCommandIn(cmd, DEFAULT_HEAVY), heavy, cmd);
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

  it('is taken atomically and says who holds it and since when; only its taker releases it; waiters line up first come, first served', () => {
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
    // Waiters line up first come, first served; dead ones leave the line.
    joinHeavyLine(repo, { label: 'first', command: 'npm test', since: '2026-01-01T00:00:00.000Z' });
    joinHeavyLine(repo, { label: 'ghost', command: 'npm test', pid: DEAD_PID });
    assert.deepEqual(heavyLine(repo).map((w) => w.label), ['first']);
    leaveHeavyLine(repo);
    assert.equal(heavyLine(repo).length, 0);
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

  it('every session reads the rule at its start, in one line, unless the project has no heavy steps', () => {
    const ctx = loadContext(repo, sb.deirHome);
    const { heavy: _set, ...project } = ctx.project;
    const rules = (heavy?: string[]) => sessionContext({ ...ctx, project: { ...project, ...(heavy ? { heavy } : {}) } }).split('\n').filter((l) => l.includes('deir heavy run'));
    const [rule, ...more] = rules();
    assert.equal(more.length, 0);
    assert.match(rule ?? '', /full tests, builds, Docker.*Stop the containers you started.*never touch another session's/);
    assert.match(rules(['make everything'])[0] ?? '', /make everything/, "the project's own heavy steps are named");
    assert.deepEqual(rules([]), []);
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

describe('heavy lock: containers a run leaves running', () => {
  let sb: Sandbox;
  let repo: string;
  let env: NodeJS.ProcessEnv;
  let list: string;
  const container = (id: string, folder?: string) => JSON.stringify({ ID: id, Names: `app-${id}`, Labels: folder ? `a=b,com.docker.compose.project.working_dir=${folder},c=d` : '' });
  const running = (...lines: string[]) => fs.writeFileSync(list, lines.join('\n'));
  const heavy = (branch: string, ...args: string[]) => {
    git(sb, repo, ['switch', '-q', '-C', branch]);
    return deir(sb, ['heavy', ...args], { cwd: repo, env });
  };
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'containers', ['--no-githooks']);
    // A docker of our own: "ps" prints the list, "compose up" adds to it what the test says it starts. As the real one,
    // it works out the size on disk of every container when it is asked for everything, and that takes too long.
    const bin = path.join(sb.dir, 'bin');
    list = path.join(bin, 'running');
    // The same folder by another name, as a temporary folder is on macOS.
    const linked = path.join(sb.dir, 'linked');
    fs.symlinkSync(repo, linked, 'junction');
    writeFiles(bin, {
      'docker.cjs': "const fs = require('fs'); const f = __dirname + '/running'; if (process.argv[2] === 'ps') { const format = process.argv.at(-1); if (/json \\.\\}|\\.Size/.test(format)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000); for (const l of fs.readFileSync(f, 'utf8').split('\\n').filter(Boolean)) console.log(format.replace(/\\{\\{json \\.\\}\\}/, l).replace(/\\{\\{\\.(\\w+)\\}\\}/g, (_, k) => JSON.parse(l)[k])); } else fs.appendFileSync(f, '\\n' + fs.readFileSync(__dirname + '/starts', 'utf8'));",
      'docker.cmd': '@node "%~dp0docker.cjs" %*\r\n',
      docker: '#!/bin/sh\nexec node "$(dirname "$0")/docker.cjs" "$@"\n',
      starts: [container('web', repo), container('db', linked), container('stranger', path.join(sb.dir, 'another-project'))].join('\n'),
    });
    fs.chmodSync(path.join(bin, 'docker'), 0o755);
    const key = Object.keys(sb.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    env = { [key]: `${bin}${path.delimiter}${sb.env[key] ?? ''}` };
  });
  after(() => sb.cleanup());

  it('another session is told whose they are and goes on; their own session is not; stopped ones are forgotten', () => {
    running(container('old', repo));
    const up = heavy('first', 'run', '--', 'docker compose up -d');
    assert.equal(up.status, 0, up.stderr);
    assert.equal(readHeavyLock(repo), null, 'the lock is free as before');

    const other = heavy('second', 'run', '--no-wait', '--', 'node -e "console.log(1 + 1)"');
    assert.equal(other.status, 0, 'nobody waits');
    assert.match(other.stdout, /Containers of first still run .*: app-web, app-db\./);
    assert.doesNotMatch(other.stdout, /app-old|app-stranger/, 'one from before, and one of another project, are not theirs');
    assert.match(heavy('second', 'status').stdout, /Free\nContainers of first still run/);
    assert.deepEqual(JSON.parse(heavy('second', 'status', '--json').stdout).containers.map((c: { name: string; label: string }) => `${c.label} ${c.name}`), ['first app-web', 'first app-db']);

    assert.doesNotMatch(heavy('first', 'run', '--', 'node -e "1"').stdout, /Containers of/);

    running(container('old', repo), container('db', repo));
    assert.match(heavy('second', 'status').stdout, /still run .*: app-db\./);
    running(container('old', repo));
    assert.doesNotMatch(heavy('second', 'status').stdout, /Containers of/);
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

  it('a lock the repo flow made by hand holds Deir back and is never taken over by itself; Deir takes the repo file too while it runs, and releasing frees both', () => {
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
    // Free, Deir takes the repo file too while it runs, so the repo flow waits; releasing frees both.
    const taken = tryTakeHeavyLock(repo, { label: 'checkout', command: 'npm test' });
    assert.equal(taken.ok, true);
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
