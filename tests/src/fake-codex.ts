// A stand-in for the Codex CLI: a small program first on the sandbox's PATH, which answers as "codex exec --json" is
// documented to. Every folder of the real PATH that has a codex of its own is left out, so no test can start it.
import fs from 'node:fs';
import path from 'node:path';
import type { Sandbox } from './helpers.js';

/** done: finishes. broken: fails after one finished turn. signed-out. hang: writes, starts a child and never ends. */
export type FakeMode = 'done' | 'broken' | 'signed-out' | 'hang';

export interface FakeCall {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  prompt: string;
}

const SCRIPT = `
const fs = require('fs'), path = require('path');
const say = (e) => console.log(JSON.stringify(e));
const { mode, answer } = JSON.parse(fs.readFileSync(path.join(__dirname, 'mode.json'), 'utf8'));
let prompt = '';
process.stdin.setEncoding('utf8').on('data', (d) => (prompt += d)).on('end', () => {
  fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env, prompt }) + '\\n');
  if (mode === 'signed-out') return console.error('Not logged in. Run \`codex login\` or set CODEX_API_KEY.'), (process.exitCode = 1);
  say({ type: 'thread.started', thread_id: 't-1' });
  say({ type: 'turn.started' });
  if (mode === 'hang') {
    const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    fs.writeFileSync(path.join(__dirname, 'child.pid'), String(child.pid));
    return setInterval(() => {}, 1000);
  }
  say({ type: 'item.completed', item: { id: 'i-1', type: 'agent_message', text: answer } });
  say({ type: 'turn.completed', usage: { input_tokens: 100000, cached_input_tokens: 60000, cache_write_input_tokens: 10000, output_tokens: 5000, reasoning_output_tokens: 2000 } });
  if (mode === 'broken') {
    say({ type: 'turn.started' });
    say({ type: 'turn.failed', error: { message: 'stream disconnected before completion' } });
    process.exitCode = 1;
  }
});
`;

export function fakeCodex(sb: Sandbox) {
  const bin = path.join(sb.dir, 'fake-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'fake.cjs'), SCRIPT);
  fs.writeFileSync(path.join(bin, 'codex.cmd'), `@"${process.execPath}" "%~dp0fake.cjs" %*\r\n`);
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake.cjs" "$@"\n`, { mode: 0o755 });
  const without = (sb.env.PATH ?? '').split(path.delimiter).filter((dir) => dir && !hasCodex(dir));
  const installed = [bin, ...without].join(path.delimiter);
  const calls = path.join(bin, 'calls.jsonl');
  return {
    /** The sandbox's PATH with the stand-in, and with no codex at all. */
    installed,
    missing: without.join(path.delimiter),
    mode: (mode: FakeMode, answer = 'Done.') => fs.writeFileSync(path.join(bin, 'mode.json'), JSON.stringify({ mode, answer })),
    calls: (): FakeCall[] => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as FakeCall) : []),
    childPid: () => Number(fs.readFileSync(path.join(bin, 'child.pid'), 'utf8')),
  };
}

function hasCodex(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((f) => /^codex(?:\.|$)/i.test(f));
  } catch {
    return false;
  }
}
