import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { listApprovals, loadFeature, readLedger, recordSpend } from '@deir/core';
import { deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

describe('hook protocol', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  after(() => sb.cleanup());

  it('pre-tool-use: exit 2 and the reason on stderr when blocked, exit 0 and silence when allowed, unreadable input blocked, nothing guarded outside a Deir project', () => {
    const r = hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command: 'git push origin main' } }, repo);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Blocked by Deir guard: pushing to a protected branch/);
    const ok = hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command: 'npm run lint' } }, repo);
    assert.equal(ok.status, 0, 'allowed');
    assert.equal(ok.stderr, '', 'no output when allowed');
    assert.equal(deir(sb, ['hook', 'pre-tool-use'], { cwd: repo, input: '{not json' }).status, 2);
    const outside = path.join(sb.dir, 'elsewhere');
    fs.mkdirSync(outside);
    assert.equal(hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command: 'git push origin main' } }, outside).status, 0);
  });

  it('the CLI refuses "approval decide" inside an agent session', () => {
    const r = deir(sb, ['approval', 'decide', 'ap-abcdef', 'approve'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(r.status, 3);
  });

  it('session-start injects the company, project, stack and staff', () => {
    const r = hook(sb, 'session-start', {}, repo);
    assert.equal(r.status, 0);
    const ctx = String((JSON.parse(r.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext);
    assert.match(ctx, /Northwind/);
    assert.match(ctx, /Willow Studio/);
    assert.match(ctx, /backend=laravel/);
    assert.match(ctx, /You are Horus/);
  });
});

describe('approvals in chat (user-prompt-submit)', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    assert.equal(deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo }).status, 0);
    assert.equal(deir(sb, ['feature', 'new', 'Checkout'], { cwd: repo }).status, 0);
  });
  after(() => sb.cleanup());

  it('records "موافق" from chat when exactly one approval is pending', () => {
    deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'contact-form', '--title', 'Spec'], { cwd: repo });
    const r = hook(sb, 'user-prompt-submit', { prompt: 'موافق' }, repo);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Deir recorded the human's decision/);
    const [a] = listApprovals(repo);
    assert.equal(a?.status, 'approved');
    assert.equal(a?.source, 'chat');
    assert.equal(loadFeature(repo, 'contact-form').gates.G1, 'approved');
  });

  it('records nothing and lists the pending items when the message is ambiguous, records a rejection with its reason when the gate is named, and says nothing for ordinary messages', () => {
    deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'checkout', '--title', 'Spec'], { cwd: repo });
    deir(sb, ['approval', 'request', '--kind', 'G2', '--feature', 'contact-form', '--title', 'Plan'], { cwd: repo });
    const r = hook(sb, 'user-prompt-submit', { prompt: 'تمام وافق' }, repo);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Deir recorded nothing/);
    assert.match(r.stdout, /checkout/);
    assert.equal(listApprovals(repo, { status: 'pending' }).length, 2);
    // Naming the gate settles it: a rejection is recorded with its reason.
    const named = hook(sb, 'user-prompt-submit', { prompt: 'reject G2: needs rate limiting' }, repo);
    assert.match(named.stdout, /G2 for contact-form rejected/);
    const g2 = listApprovals(repo).find((a) => a.kind === 'G2');
    assert.equal(g2?.status, 'rejected');
    assert.equal(g2?.note, 'needs rate limiting');
    assert.equal(hook(sb, 'user-prompt-submit', { prompt: 'make the button bigger' }, repo).stdout, '', 'says nothing for ordinary messages');
  });
});

describe('budget hard stop', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  after(() => sb.cleanup());

  const read = () => hook(sb, 'pre-tool-use', { tool_name: 'Read', tool_input: { file_path: path.join(repo, 'README.md') } }, repo);

  it('unlimited (the default) never blocks, and spend is still recorded', () => {
    recordSpend(sb.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'backend-builder', usd: 16, input_tokens: 1000, output_tokens: 1000, source: 'test' });
    assert.equal(readLedger(sb.deirHome).length, 1);
    assert.equal(read().status, 0);
    const b = deir(sb, ['budget'], { cwd: repo });
    assert.equal(b.status, 0);
    assert.match(b.stdout, /organization northwind: \$16\.00 today, \$16\.00 this month; budget unlimited/);
    assert.match(b.stdout, /project willow-studio: .*budget unlimited/);
    assert.match(fs.readFileSync(path.join(sb.deirHome, 'companies', 'northwind', 'company.yaml'), 'utf8'), /mode: unlimited/);
    assert.equal(listApprovals(repo).filter((a) => a.kind === 'budget').length, 0);
  });

  it('only a human sets a budget', () => {
    const r = deir(sb, ['budget', 'set', 'limited', '--monthly', '100'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(r.status, 3);
    assert.match(hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command: 'deir budget set unlimited' } }, repo).stderr, /changing a budget/);
    assert.equal(deir(sb, ['budget', 'set', 'limited', '--monthly', '-5'], { cwd: repo }).status, 64);
  });

  it('limited blocks every tool call at the cap and asks for a raise; an approved raise lifts it', () => {
    const set = deir(sb, ['budget', 'set', 'limited', '--monthly', '100', '--daily', '15'], { cwd: repo });
    assert.equal(set.status, 0, set.stderr);
    assert.match(set.stdout, /limited: \$100\/month, \$15\/day/);
    const r = read();
    assert.equal(r.status, 2);
    assert.match(r.stderr, /budget hard stop: organization northwind spent \$16\.00 today \(daily cap \$15\)/);
    const raise = listApprovals(repo, { status: 'pending' }).find((a) => a.kind === 'budget');
    assert.ok(raise);
    assert.equal(raise.ref?.startsWith('budget-organization-day-'), true);
    assert.equal(read().status, 2, 'still blocked: one pending raise, not a second one');
    assert.equal(listApprovals(repo, { status: 'pending' }).filter((a) => a.kind === 'budget').length, 1);
    assert.equal(deir(sb, ['budget'], { cwd: repo }).status, 1);

    const ok = hook(sb, 'user-prompt-submit', { prompt: 'approve budget' }, repo);
    assert.match(ok.stdout, /budget/);
    assert.equal(read().status, 0);
    assert.match(deir(sb, ['budget'], { cwd: repo }).stdout, /limited \(\$100\/month, \$30\/day with approved raises\)/);
  });

  it('a monthly cap blocks too, and per-agent caps stop only that agent', () => {
    const set = deir(sb, ['budget', 'set', 'unlimited', '--project', 'willow-studio', '--agent-daily', '5'], { cwd: repo });
    assert.equal(set.status, 0, set.stderr);
    const ptah = hook(sb, 'pre-tool-use', { tool_name: 'Read', agent_type: 'ptah', agent_id: 'a1', tool_input: { file_path: path.join(repo, 'README.md') } }, repo);
    assert.equal(ptah.status, 2);
    assert.match(ptah.stderr, /backend-builder on willow-studio spent \$16\.00 today/);
    assert.equal(read().status, 0, 'the main session is not that agent');
    recordSpend(sb.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'chief-of-staff', usd: 90, input_tokens: 1, output_tokens: 1, source: 'test' });
    const r = read();
    assert.equal(r.status, 2);
    assert.match(r.stderr, /this month \(monthly cap \$100\)/);
  });

  it('records spend from a Claude Code transcript at Stop, once per line', () => {
    const transcript = path.join(sb.dir, 'session.jsonl');
    const msg = (id: string) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-4-5', usage: { input_tokens: 1000, output_tokens: 2000 } } });
    fs.writeFileSync(transcript, `${msg('m1')}\n${msg('m1')}\n${msg('m2')}\n`);
    const before = readLedger(sb.deirHome).length;
    hook(sb, 'stop', { transcript_path: transcript }, repo);
    hook(sb, 'stop', { transcript_path: transcript }, repo);
    const added = readLedger(sb.deirHome).slice(before);
    assert.equal(added.length, 1);
    assert.equal(added[0]?.output_tokens, 4000);
    assert.equal(added[0]?.agent, 'chief-of-staff');
  });
});

describe('subagent-stop', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
  });
  after(() => sb.cleanup());

  const transcript = (text: string) => {
    const file = path.join(sb.dir, `agent-${Math.random().toString(16).slice(2)}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', message: { id: 'a1', model: 'claude-sonnet-4-5', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 10 } } }) + '\n');
    return file;
  };

  it('records the subagent\'s HANDOFF line, prints what the DoD still misses, and refuses a handoff that skips an unapproved gate', () => {
    const r = hook(sb, 'subagent-stop', { agent_type: 'thoth', agent_transcript_path: transcript('Done.\nHANDOFF: to=isis files=research.md status=done note=six competitors') }, repo);
    assert.equal(r.status, 0);
    const msg = String((JSON.parse(r.stdout) as { systemMessage: string }).systemMessage);
    assert.match(msg, /handoff recorded: researcher -> isis/);
    assert.match(msg, /still misses/);
    const s = loadFeature(repo, 'contact-form');
    assert.equal(s.agents.researcher?.status, 'done');
    assert.equal(s.stage, 'spec');
    const skip = hook(sb, 'subagent-stop', { agent_type: 'isis', agent_transcript_path: transcript('HANDOFF: to=imhotep files=spec.md') }, repo);
    assert.match(skip.stdout, /gate G1 for contact-form is not approved/, 'a handoff that skips an unapproved gate is refused');
  });
});
