// Agents that run on Codex: "deir agent run" with a stand-in for the Codex CLI (fake-codex.ts). What it is started
// with, what is recorded, what stops it before it starts, and who may start it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { agentTool, eventStore, loadContext, loadFeature, readLedger, runAgent, setAgentAi, toolLimits } from '@deir/core';
import { fakeCodex } from './fake-codex.js';
import { deir, git, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('an agent that runs on Codex', () => {
  let sb: Sandbox;
  let root: string;
  let codex: ReturnType<typeof fakeCodex>;
  const horus = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'sess-1', DEIR_USER_TOKEN: 'a-secret', OPENAI_API_KEY: 'another' };
  const run = (args: string[], env: NodeJS.ProcessEnv = {}, input = 'Look at the contact form') => deir(sb, ['agent', 'run', ...args], { cwd: root, input, env: { PATH: codex.installed, ...env } });
  const events = () => eventStore(root, sb.deirHome).list().filter((e) => /^agent\.st/.test(e.type) && e.actor === 'code-reviewer');
  const spend = () => readLedger(sb.deirHome).filter((s) => s.source === 'codex-exec');

  before(() => {
    sb = sandbox();
    root = initProject(sb);
    codex = fakeCodex(sb);
    codex.mode('done');
    const set = deir(sb, ['agent', 'edit', 'code-reviewer', '--tool', 'codex', '--model', 'gpt-6.2-sol'], { cwd: root });
    assert.equal(set.status, 0, set.stderr);
    assert.equal(deir(sb, ['feature', 'new', 'Contact form', '--kind', 'fix', '--affects', 'backend'], { cwd: root }).status, 0);
  });
  after(() => sb.cleanup());

  it("does one task in the feature's worktree, and records it like any other agent's work", () => {
    const wt = path.join(sb.dir, 'repo-contact');
    const open = deir(sb, ['session', 'start', 'contact-form', '--path', wt, '--no-open'], { cwd: root });
    assert.equal(open.status, 0, open.stderr);
    writeFiles(wt, { 'app/Contact.php': '<?php // the form\n' });
    hook(sb, 'session-start', { session_id: 'sess-1', source: 'startup' }, root);
    codex.mode('done', 'Two notes.\nHANDOFF: to=horus files=review.md status=done note=Two small notes');
    const r = run(['maat', '--feature', 'contact-form'], horus);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Two notes\.[\s\S]*handoff recorded: code-reviewer -> horus/);

    const call = codex.calls().at(-1)!;
    assert.equal(fs.realpathSync.native(call.cwd), fs.realpathSync.native(wt));
    assert.match(call.prompt, /You are Maat[\s\S]*## Your task\nLook at the contact form/);
    assert.match(call.prompt, /`deir feature base` prints for you:\nThe change of contact-form starts at [0-9a-f]{40} \(from main\)[\s\S]*app\/Contact\.php/);
    assert.ok(!call.args.some((a) => a.includes('contact form')), 'the task goes in on stdin');
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'gpt-6.2-sol');
    assert.ok(call.args.includes("approval_policy='never'") && call.args.includes('permissions.deir.network.enabled=false'));
    assert.ok(!call.args.some((a) => /dangerously|yolo|--sandbox/.test(a)));
    assert.equal(call.env.DEIR_AGENT, 'code-reviewer');
    for (const secret of ['DEIR_USER_TOKEN', 'OPENAI_API_KEY', 'DEIR_HOME', 'CLAUDE_CODE_SESSION_ID']) assert.equal(call.env[secret], undefined, secret);

    assert.deepEqual(events().map((e) => [e.type, e.feature, e.session, e.data?.tool, e.data?.status]), [
      ['agent.started', 'contact-form', 'sess-1', 'codex', undefined],
      ['agent.stopped', 'contact-form', 'sess-1', 'codex', 'done'],
    ]);
    // 30,000 plain at $2, 60,000 cached at $0.10, 10,000 written at $2.50 and 5,000 out at $10, per million.
    assert.deepEqual(spend().map((s) => [s.agent, s.feature, s.usd, s.input_tokens, s.output_tokens]), [['code-reviewer', 'contact-form', 0.141, 40000, 5000]]);
    assert.equal(loadFeature(root, 'contact-form').agents['code-reviewer']?.status, 'done');
  });

  it('says what went wrong, records what the run spent, and never hands the work to Claude', () => {
    const cases: { mode: 'broken' | 'signed-out' | 'hang'; more?: string[]; message: RegExp; reason: string; paid: number }[] = [
      { mode: 'broken', message: /did not finish on Codex: stream disconnected/, reason: 'failed', paid: 1 },
      { mode: 'signed-out', message: /not signed in .*Run "codex login"/, reason: 'signed_out', paid: 0 },
      { mode: 'hang', more: ['--timeout', '0.05'], message: /longer than its time limit/, reason: 'timeout', paid: 0 },
    ];
    for (const c of cases) {
      const paid = spend().length;
      codex.mode(c.mode);
      const r = run(['code-reviewer', '--feature', 'contact-form', ...(c.more ?? [])], horus);
      assert.equal(r.status, 1, c.mode);
      assert.match(r.stderr, c.message);
      assert.deepEqual([events().at(-1)?.type, events().at(-1)?.data?.status, events().at(-1)?.data?.reason], ['agent.stopped', 'failed', c.reason]);
      assert.equal(spend().length - paid, c.paid, c.mode);
      assert.equal(loadFeature(root, 'contact-form').agents['code-reviewer']?.status, 'failed');
    }
    assert.throws(() => process.kill(codex.childPid(), 0), 'what the stuck run had started is stopped too');
    assert.ok(!fs.existsSync(path.join(root, '.claude', 'agents', 'maat.md')), 'there is no Claude copy of the agent to fall back to');
  });

  it('does not start without the tool, past a limit or past an unapproved gate', () => {
    codex.mode('done');
    const before = [codex.calls().length, events().length];
    const none = run(['code-reviewer'], { ...horus, PATH: codex.missing });
    assert.deepEqual([none.status, /Codex is not installed .*did not start/.test(none.stderr)], [1, true], none.stderr);

    assert.equal(deir(sb, ['budget', 'set', 'limited', '--feature', 'contact-form', '--max', '0.1'], { cwd: root }).status, 0);
    const limit = run(['code-reviewer', '--feature', 'contact-form'], horus);
    assert.deepEqual([limit.status, /budget hard stop.*did not start/.test(limit.stderr)], [1, true], limit.stderr);
    assert.match(deir(sb, ['approval', 'list'], { cwd: root }).stdout, /budget/);
    assert.equal(deir(sb, ['budget', 'set', 'unlimited', '--feature', 'contact-form'], { cwd: root }).status, 0);

    assert.equal(deir(sb, ['agent', 'edit', 'backend-builder', '--tool', 'codex', '--model', 'gpt-6-luna'], { cwd: root }).status, 0);
    assert.equal(deir(sb, ['feature', 'new', 'Price list'], { cwd: root }).status, 0);
    const gate = run(['backend-builder', '--feature', 'price-list'], horus);
    assert.deepEqual([gate.status, /G1 .*not approved|not approved/i.test(gate.stderr)], [1, true], gate.stderr);
    assert.deepEqual([codex.calls().length, events().length], before);
  });

  it('lets only the chief of staff or a person start it, on the tool and model a person chose', () => {
    const calls = codex.calls().length;
    for (const [args, env] of [
      [['code-reviewer'], { DEIR_AGENT: 'code-reviewer' }],
      [['code-reviewer'], { CODEX_SANDBOX: 'seatbelt' }],
      [['code-reviewer', '--model', 'gpt-6.3-astra'], horus],
      [['code-reviewer', '--file', path.join(root, '.env')], horus],
      [['code-reviewer', '--timeout', '100000'], horus],
      [['architect'], horus],
    ] as [string[], NodeJS.ProcessEnv][]) assert.equal(run(args, env).status, 64, args.join(' '));
    assert.equal(codex.calls().length, calls);
    for (const human of [['agent', 'edit', 'code-reviewer', '--default'], ['budget', 'set', 'unlimited', '--feature', 'contact-form'], ['approval', 'decide', 'A-1', 'approved']]) {
      assert.notEqual(deir(sb, human, { cwd: root, env: { DEIR_AGENT: 'code-reviewer' } }).status, 0, `an agent on Codex cannot: ${human.join(' ')}`);
    }

    const tool = (command: string, more = {}) => hook(sb, 'pre-tool-use', { session_id: 'sess-1', tool_name: 'Bash', tool_input: { command }, ...more }, root).status;
    assert.equal(tool('deir agent run maat --feature contact-form'), 0);
    assert.equal(tool('deir agent run maat --feature contact-form', { agent_id: 'a-1', agent_type: 'ptah' }), 2);
    assert.equal(tool('codex exec --dangerously-bypass-approvals-and-sandbox "do it"'), 2);
    assert.equal(tool('codex --yolo'), 2);
  });

  it('keeps each agent to what its own list allows, and refuses the ones Codex cannot hold to it', () => {
    const args = (write: boolean) => agentTool('codex')!.args({ model: 'gpt-6-luna', write, web: false, commands: true, git: true, writable: ['/w/feature'], secret: ['/home/.deir'] }, 'linux').join('\n');
    const files = (write: boolean) => /permissions\.deir\.filesystem=(.*)/.exec(args(write))![1]!;
    assert.match(args(false), /extends=':read-only'/);
    assert.ok(files(false).includes("'.'='read'") && !files(false).includes("'write'"));
    for (const rule of ["'.'='write'", "'.git'='read'", "'.claude'='read'", "'.deir'='read'", "'**/.env'='deny'", "'/w/feature'='write'", "'/home/.deir'='deny'"]) assert.ok(files(true).includes(rule), rule);

    const agent = { role: 'data-analyst', tools: ['Read', 'Bash'], disallowedTools: [] as string[] };
    assert.deepEqual(toolLimits(agent), { write: false, web: false });
    assert.deepEqual(toolLimits({ ...agent, tools: [], disallowedTools: ['WebSearch', 'WebFetch'] }), { write: true, web: false });
    assert.equal(toolLimits({ ...agent, tools: [], permissionMode: 'plan' }).write, false);

    assert.throws(() => setAgentAi('northwind', 'chief-of-staff', { tool: 'codex', model: 'gpt-6.2-sol' }, sb.deirHome), /cannot run on Codex/);
    const file = path.join(sb.dir, 'ibis.md');
    fs.writeFileSync(file, '---\nrole: data-analyst\nname: Ibis\ndescription: Reads the data.\ndepartment: product\nruntime: codex\ntier: gpt-6-luna\ndisallowed_tools: [Bash]\n---\nYou are {{name}}.\n');
    const add = deir(sb, ['agent', 'add', '--file', file], { cwd: root });
    assert.deepEqual([add.status !== 0, /cannot keep to these limits of the agent: Bash/.test(add.stderr)], [true, true], add.stderr);
  });

  it('says which protected files changed while the agent worked', async () => {
    codex.mode('done');
    const ctx = loadContext(root, sb.deirHome);
    const agent = ctx.company.departments.flatMap((d) => d.agents).find((a) => a.role === 'code-reviewer')!;
    const settings = path.join(root, '.mcp.json');
    const going = runAgent(ctx, agent, { cwd: root, prompt: 'x', env: { ...sb.env, PATH: codex.installed } });
    fs.writeFileSync(settings, '{"mcpServers":{}}');
    assert.deepEqual((await going).changed, ['.mcp.json']);
    fs.rmSync(settings);
    assert.equal(git(sb, root, ['status', '--porcelain', '.mcp.json']).stdout, '');
  });
});
