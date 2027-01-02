// deir heavy run [--no-wait] [--timeout <min>] -- <command...>   run a heavy step under the heavy lock
// deir heavy status [--json]                                     who holds the lock, since when, who waits
// deir heavy release                                             humans only: take a lock away by hand
//
// Coding sessions run in parallel without a limit. A heavy step (the full test suite, a build, Docker,
// Playwright, the full gate) runs one session at a time: "deir heavy run" waits its turn (first come, first
// served), takes .deir/heavy.lock, runs the command, and releases the lock when the command ends, green or red.
// A holder whose process died, or whose heartbeat stopped for two minutes, is released by the next session.
import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  beatHeavyLock, gitHead, HEAVY_HEARTBEAT_MS, heavyLine, heavyStatus, joinHeavyLine, leaveHeavyLine, listSessions, loadContext,
  heavyContainers, noteHeavyContainers, othersContainers, realPath, releaseHeavyLock, runningContainers, startsContainers, tryTakeHeavyLock, worktreeFor, type HeavyContainer, type HeavyHolder, type HeavyWho, type ProjectContext,
} from '@deir/core';
import { isAgentSession, out, outJson, parse, UsageError } from '../args.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 24-hour HH:MM with Western digits, whatever the system locale (terminal output stays plain). */
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

function describe(h: HeavyHolder): string {
  return `${h.label}${h.sha ? ` @ ${h.sha}` : ''} since ${hhmm(h.since)}${h.command ? ` (${h.command})` : ''}`;
}

/** Whose containers still run, a line per session; nobody waits for them. */
function containerLines(containers: HeavyContainer[]): string[] {
  const by = new Map<string, HeavyContainer[]>();
  for (const c of containers) by.set(c.session ?? c.label, [...(by.get(c.session ?? c.label) ?? []), c]);
  return [...by.values()].map((l) => `Containers of ${l[0]!.label} still run since ${hhmm(l[0]!.since)} and use memory; they are that session's to stop: ${l.map((c) => c.name).join(', ')}.`);
}

/** Who runs this: the session of this directory (its worktree's feature), the branch and the commit. */
function whoAmI(ctx: ProjectContext, cwd: string): HeavyWho {
  const root = ctx.project.root;
  const wt = worktreeFor(root, cwd);
  const dir = realPath(cwd);
  const agent = isAgentSession();
  const session = agent
    ? listSessions(root).find((s) => !s.ended_at && (realPath(s.cwd) === dir || (wt && s.feature === wt.feature && s.kind === 'work')))
    : undefined;
  const feature = wt?.feature ?? session?.feature;
  const head = gitHead(cwd);
  return {
    label: feature ?? head.branch ?? 'terminal',
    ...(session ? { session: session.id } : {}),
    ...(feature ? { feature } : {}),
    ...head,
    by: agent ? 'agent' : 'human',
  };
}

function commandOf(argv: string[]): { opts: string[]; command: string } {
  const i = argv.indexOf('--');
  if (i < 0) throw new UsageError('usage: deir heavy run [--no-wait] [--timeout <min>] -- <command...>');
  const words = argv.slice(i + 1);
  if (!words.length) throw new UsageError('no command after --');
  const command = words.length === 1 ? words[0]! : words.map((w) => (/[\s"]/.test(w) ? `"${w.replace(/"/g, '\\"')}"` : w)).join(' ');
  return { opts: argv.slice(0, i), command };
}

async function run(argv: string[]): Promise<number> {
  const { opts, command } = commandOf(argv);
  const a = parse(opts, { 'no-wait': { type: 'boolean' }, timeout: { type: 'string' }, repo: { type: 'string' } });
  const cwd = process.cwd();
  const ctx = loadContext(a.str('repo') ? path.resolve(a.str('repo')!) : cwd);
  const root = ctx.project.root;
  const who = { ...whoAmI(ctx, cwd), command };
  const timeoutMin = a.str('timeout') ? Number(a.str('timeout')) : undefined;
  if (timeoutMin !== undefined && !(timeoutMin > 0)) throw new UsageError('--timeout is minutes, more than 0');
  const deadline = timeoutMin ? Date.now() + timeoutMin * 60_000 : Infinity;

  let holding = false;
  let waiting = false;
  const cleanup = () => {
    if (holding) releaseHeavyLock(root, { by: who.by === 'human' ? 'human' : 'deir' });
    if (waiting) leaveHeavyLine(root);
    holding = false;
    waiting = false;
  };
  process.on('exit', cleanup);

  // Wait in line: everyone joins the line first and only the first live waiter tries to take the lock, so the
  // order is first come, first served.
  let lastSaid = '';
  let waitedSince: string | undefined;
  for (let beat = 0; ; beat += 1) {
    if (beat % 15 === 0) joinHeavyLine(root, who);
    waiting = true;
    const line = heavyLine(root);
    const pos = line.findIndex((w) => w.pid === process.pid);
    let say: string;
    if (pos <= 0) {
      const r = tryTakeHeavyLock(root, who, Date.now(), waitedSince);
      if (r.ok) {
        if (r.tookOver) out(`The heavy lock of ${describe(r.tookOver)} was released: ${r.tookOver.stale}.`);
        holding = true;
        leaveHeavyLine(root);
        waiting = false;
        break;
      }
      say = `the heavy lock is held by ${describe(r.holder)}`;
    } else {
      say = `${pos} session(s) ahead of you in line for the heavy lock`;
    }
    if (a.bool('no-wait')) {
      cleanup();
      out(`Busy: ${say}. Coding, lint, typecheck and single test files go on without it.`);
      return 75;
    }
    waitedSince ??= new Date().toISOString();
    if (say !== lastSaid) out(`Waiting: ${say}. Coding, lint, typecheck and single test files go on meanwhile; this run starts by itself.`);
    lastSaid = say;
    if (Date.now() > deadline) {
      cleanup();
      out(`Gave up after ${timeoutMin} min waiting for the heavy lock.`);
      return 75;
    }
    await sleep(2000);
  }

  out(`Heavy lock taken (${who.label}${who.sha ? ` @ ${who.sha}` : ''}): ${command}`);
  containerLines(othersContainers(root, who)).forEach((l) => out(l));
  const before = startsContainers(command) ? runningContainers() : null;
  const child = spawn(command, { cwd, stdio: 'inherit', shell: true, windowsHide: true });
  const heart = setInterval(() => {
    if (!beatHeavyLock(root)) out('Note: the heavy lock was taken away from this run.');
  }, HEAVY_HEARTBEAT_MS);
  const stop = () => child.kill('SIGINT');
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const code = await new Promise<number>((resolve) => {
    child.on('error', (e) => {
      out(`could not start the command: ${e.message}`);
      resolve(127);
    });
    child.on('exit', (c, sig) => resolve(c ?? (sig ? 130 : 1)));
  });
  clearInterval(heart);
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  if (before) noteHeavyContainers(root, who, cwd, before);
  cleanup();
  out(`Heavy lock released (exit ${code}).`);
  return code;
}

function status(argv: string[]): number {
  const a = parse(argv, { json: { type: 'boolean' }, repo: { type: 'string' } });
  const ctx = loadContext(a.str('repo') ? path.resolve(a.str('repo')!) : process.cwd());
  const s = { ...heavyStatus(ctx.project.root), containers: heavyContainers(ctx.project.root) };
  if (a.bool('json')) {
    outJson(s);
    return 0;
  }
  out(s.holder ? `Held by ${describe(s.holder)}${s.holder.stale ? `; dead (${s.holder.stale}), the next run takes it over` : ''}` : 'Free');
  s.waiting.forEach((w, i) => out(`  ${i + 1}. ${w.label} waits since ${hhmm(w.since)} (${w.command})`));
  containerLines(s.containers).forEach((l) => out(l));
  return 0;
}

function release(argv: string[]): number {
  const a = parse(argv, { repo: { type: 'string' } });
  if (isAgentSession()) {
    throw new UsageError('an agent never takes away a lock it did not take: "deir heavy run" releases its own, and a dead one is released by the next run');
  }
  const ctx = loadContext(a.str('repo') ? path.resolve(a.str('repo')!) : process.cwd());
  const was = releaseHeavyLock(ctx.project.root, { force: true, by: 'human:cli' });
  out(was ? `Released the heavy lock of ${describe(was)}. If that run is still going, it keeps running without the lock.` : 'The heavy lock is free.');
  return 0;
}

export async function heavyCommand(argv: string[]): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === 'run') return run(rest);
  if (sub === 'status' || sub === undefined) return status(rest);
  if (sub === 'release') return release(rest);
  throw new UsageError('usage: deir heavy run [--no-wait] [--timeout <min>] -- <command...> | status [--json] | release');
}
