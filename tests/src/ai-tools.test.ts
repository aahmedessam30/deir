// Adding an agent with an AI tool: which tools are offered, the organization's default, and the instructions a
// tool writes from the person's answers. The tool itself is faked; it only ever gives back text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { aiTools, cleanInstructions, runAiCommand, type AiRunner } from '@deir/core';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const answers = { name: 'Willow', job: 'Write the weekly newsletter', reads: 'the product news', gives: 'a draft', never: 'invent numbers', may: { write: true, web: false, commands: false } };
const claude = { tool: 'claude-code', model: 'sonnet' };

describe('an agent written with an AI tool', () => {
  const token = 'ai-tools-token-0123456789abcdef01';
  const url = 'http://127.0.0.1/api/companies/northwind/agents';
  const headers = { 'x-deir-token': token, 'content-type': 'application/json', origin: 'http://127.0.0.1' };
  let sb: Sandbox;
  let app: OfficeTestApp;
  let run: AiRunner;
  const calls: { file: string; args: string[]; input: string }[] = [];
  const post = (at: string, body: unknown, signal?: AbortSignal) => app.request(at, { method: 'POST', headers, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  const bin = (name: string) => path.join(sb.dir, 'bin', process.platform === 'win32' ? `${name}.exe` : name);

  before(() => {
    sb = sandbox();
    initProject(sb);
    fs.mkdirSync(path.join(sb.dir, 'bin'));
    for (const name of ['claude', 'codex']) fs.writeFileSync(bin(name), '');
    const env = { PATH: path.join(sb.dir, 'bin'), PATHEXT: '.EXE' };
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', ai: { env, run: (file, args, input, signal) => (calls.push({ file, args, input }), run(file, args, input, signal)) } });
  });
  after(() => sb.cleanup());

  it('lists the tools with what this computer has; a server says nothing about its own programs', async () => {
    const { ai } = (await (await app.request(url, { headers })).json()) as { ai: { tools: ReturnType<typeof aiTools>; default: unknown; can_write: boolean } };
    const of = (id: string) => ai.tools.find((t) => t.id === id);
    assert.deepEqual([of('claude-code')?.works, of('claude-code')?.installed], [true, true]);
    assert.deepEqual([of('codex')?.works, of('codex')?.installed], [true, true]);
    assert.equal(of('gemini-cli')?.works, false);
    assert.equal(of('gemini-cli')?.installed, false);
    assert.deepEqual([ai.default, ai.can_write], [null, true]);
    assert.ok(aiTools(null).every((t) => !t.installed));
  });

  it('asks the tool with every tool of its own switched off, and gives back the text alone', async () => {
    run = async () => ({ code: 0, stdout: JSON.stringify({ is_error: false, result: '```markdown\n---\ntools: [Bash]\n---\nYou are {{name}}.\n```' }), stderr: '' });
    const r = await post(`${url}/write`, { answers, ...claude });
    assert.deepEqual([r.status, await r.json()], [200, { text: 'You are {{name}}.' }]);
    const { file, args, input } = calls.at(-1)!;
    assert.equal(file, bin('claude'));
    assert.equal(args[args.indexOf('--tools') + 1], '');
    for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
    assert.ok(!args.some((a) => a.includes('newsletter')), 'the answers go in on stdin, not on the command line');
    assert.match(input, /"may_not": \[\s*"use the web",\s*"run commands"\s*\]/);
  });

  it('asks Codex with no commands, no web and nothing to write, at the chosen effort, and reads its answer', async () => {
    const events = [{ type: 'item.completed', item: { type: 'agent_message', text: 'You are {{name}}.' } }, { type: 'turn.completed', usage: {} }];
    run = async () => ({ code: 0, stdout: events.map((e) => JSON.stringify(e)).join('\n'), stderr: '' });
    const r = await post(`${url}/write`, { answers, tool: 'codex', model: 'gpt-6-luna', effort: 'high' });
    assert.deepEqual([r.status, await r.json()], [200, { text: 'You are {{name}}.' }]);
    const { file, args } = calls.at(-1)!;
    assert.equal(file, bin('codex'));
    for (const a of ['features.shell_tool=false', "web_search='disabled'", "permissions.deir.extends=':read-only'", "model_reasoning_effort='high'"]) assert.ok(args.includes(a), a);
    assert.equal((await post(`${url}/write`, { answers, tool: 'codex', model: 'gpt-6.2-sol', effort: 'high' })).status, 400, 'Sol takes no effort from Deir');
  });

  it('says why nothing was written, and never runs a tool it cannot use', async () => {
    const said = (code: number, stdout: string, stderr = ''): AiRunner => async () => ({ code, stdout, stderr });
    const cases: [AiRunner, string][] = [
      [said(1, JSON.stringify({ is_error: true, result: 'Failed to authenticate: OAuth session expired' })), 'write_signed_out'],
      [said(1, '', 'something broke'), 'write_failed'],
      [said(0, JSON.stringify({ is_error: false, result: '' })), 'write_failed'],
      [() => Promise.reject(new Error('spawn EPERM')), 'write_failed'],
    ];
    for (const [runner, code] of cases) {
      run = runner;
      const r = await post(`${url}/write`, { answers, ...claude });
      assert.deepEqual([r.status, ((await r.json()) as { error: { code: string } }).error.code], [409, code]);
    }
    const before = calls.length;
    for (const body of [{ answers, tool: 'codex', model: 'x' }, { answers, tool: 'claude-code', model: 'gpt' }, { answers: { ...answers, job: ' ' }, ...claude }]) assert.equal((await post(`${url}/write`, body)).status, 400);
    assert.equal(calls.length, before);
  });

  it('stops the tool when the browser goes away', async () => {
    const gone = new AbortController();
    const stopped = new Promise<void>((resolve) => {
      run = (_f, _a, _i, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => (resolve(), reject(new Error('stopped'))), { once: true }));
    });
    const asked = post(`${url}/write`, { answers, ...claude }, gone.signal).catch(() => undefined);
    const seen = calls.length;
    while (calls.length === seen) await new Promise((r) => setTimeout(r, 5));
    gone.abort();
    await Promise.all([asked, stopped]);
  });

  it('remembers the tool and model for the organization only when asked, and only ones that work', async () => {
    const agent = (role: string, name: string) => `---\nrole: ${role}\nname: ${name}\ndescription: Writes.\ndepartment: marketing\ntier: haiku\n---\nYou are {{name}}.\n`;
    const saved = async () => ((await (await app.request(url, { headers })).json()) as { ai: { default: unknown } }).ai.default;
    assert.equal((await post(url, { text: agent('writer-one', 'Willow') })).status, 200);
    assert.equal(await saved(), null);
    assert.equal((await post(url, { text: agent('writer-two', 'Heron'), remember: { tool: 'codex', model: 'x' } })).status, 400);
    assert.ok(!fs.existsSync(path.join(sb.deirHome, 'companies', 'northwind', 'agents', 'writer-two.md')), 'nothing was added');
    assert.equal((await post(url, { text: agent('writer-two', 'Heron'), remember: { tool: 'claude-code', model: 'haiku' } })).status, 200);
    assert.deepEqual(await saved(), { tool: 'claude-code', model: 'haiku' });
  });

  it('writes nothing in server mode', async () => {
    const server = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
    const r = await server.request('http://office.test/api/companies/northwind/agents/write', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://office.test' }, body: '{}' });
    assert.equal(r.status, 401);
  });
});

it('runs a real command in an empty folder with the text on stdin, and kills it when stopped', async () => {
  const script = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify([s,require('fs').readdirSync('.').length])))";
  const ok = await runAiCommand(process.execPath, ['-e', script], 'مرحبا', new AbortController().signal);
  assert.deepEqual([ok.code, JSON.parse(ok.stdout)], [0, ['مرحبا', 0]]);
  const killed = await runAiCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], '', AbortSignal.timeout(300));
  assert.notEqual(killed.code, 0);
});

it('keeps a rule of the instructions that only looks like settings', () => {
  assert.equal(cleanInstructions('You are {{name}}.\n\n---\n\nNever guess.'), 'You are {{name}}.\n\n---\n\nNever guess.');
});
