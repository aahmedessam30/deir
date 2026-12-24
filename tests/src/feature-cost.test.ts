// What a work item cost: messages priced as the API bills them, a transcript counted once however its lines
// arrive, spend linked to the item that was worked on, and the item's own limit with its raises.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { endSession, listApprovals, loadCompany, readLedger, recordSession, recordSpend, registerWorktree, setFeatureBudget, usageFromTranscript } from '@deir/core';
import { officeApp } from './office-app.js';
import { deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

type Usage = Record<string, unknown>;
const line = (id: string, model: string, usage: Usage) => `${JSON.stringify({ type: 'assistant', message: { id, model, usage } })}\n`;
const M = 1_000_000;

describe('the cost of a transcript', () => {
  it('prices each message by its model, how long its cache lives, and how it ran', () => {
    const cases: [string, string, Usage, number][] = [
      ['Opus 5.6 input and output', 'claude-opus-5-6', { input_tokens: M, output_tokens: M }, 24],
      ['a cache write kept 5 minutes, and one kept an hour', 'claude-opus-5-5', { cache_creation_input_tokens: 2 * M, cache_creation: { ephemeral_5m_input_tokens: M, ephemeral_1h_input_tokens: M } }, 13],
      ['a cache write with no split counts as 5 minutes', 'claude-opus-5-5', { cache_creation_input_tokens: M }, 5],
      ['a cache read of a 5.5 model is 0.05x', 'claude-opus-5-5', { cache_read_input_tokens: M }, 0.2],
      ['a cache read of an older model is 0.1x', 'claude-opus-4-5-20251101', { cache_read_input_tokens: M }, 0.5],
      ['Opus 4 with its date is not version 4.20', 'claude-opus-4-20250514', { input_tokens: M }, 15],
      ['Sonnet 4.6', 'claude-sonnet-4-6', { output_tokens: M }, 15],
      ['Sonnet 5', 'us.anthropic.claude-sonnet-5', { output_tokens: M }, 10],
      ['Fable is not priced as Sonnet', 'claude-fable-5-2', { input_tokens: M, cache_read_input_tokens: M }, 8.2],
      ['a short Haiku 5.5 prompt', 'claude-haiku-5-5', { input_tokens: 100_000 }, 0.01],
      ['a long Haiku 5.5 prompt, cache reads included', 'claude-haiku-5-5', { input_tokens: 100_000, cache_read_input_tokens: 100_000 }, 0.055],
      ['fast mode', 'claude-opus-5-6', { output_tokens: M, speed: 'fast' }, 40],
      ['US-only inference', 'claude-opus-5-6', { output_tokens: M, inference_geo: 'us' }, 22],
      ['web searches', 'claude-opus-5-6', { server_tool_use: { web_search_requests: 3 } }, 0.03],
    ];
    for (const [why, model, usage, usd] of cases) assert.equal(Number(usageFromTranscript(line('m', model, usage), {}).usage.usd.toFixed(6)), usd, why);
  });

  it('counts a message once, with its final output, also when a hook ran in the middle of it', () => {
    // One line per content block, the same id; the last line has the full output count.
    const text = line('m1', 'claude-opus-5-6', { input_tokens: 1000, output_tokens: 5 }) + '{"type":"user"}\n' + line('m1', 'claude-opus-5-6', { input_tokens: 1000, output_tokens: 900 }) + line('m2', 'claude-opus-5-6', { input_tokens: 10, output_tokens: 20 });
    const whole = usageFromTranscript(text, {}).usage;
    assert.deepEqual([whole.input_tokens, whole.output_tokens], [1010, 920]);
    for (const stop of [1, 2, 3]) {
      const first = usageFromTranscript(text.split('\n').slice(0, stop).join('\n') + '\n', {});
      const rest = usageFromTranscript(text, {}, first.lines);
      assert.equal(first.lines, stop);
      assert.equal(first.usage.output_tokens + rest.usage.output_tokens, 920, `a hook after line ${stop}`);
      assert.equal(first.usage.input_tokens + rest.usage.input_tokens, 1010, `a hook after line ${stop}`);
      assert.equal((first.usage.usd + rest.usage.usd).toFixed(8), whole.usd.toFixed(8), `a hook after line ${stop}`);
    }
  });

  it("uses the list price for the prices Deir once wrote into company.yaml, and keeps one somebody edited", () => {
    const sb = sandbox();
    try {
      initProject(sb);
      const file = path.join(sb.deirHome, 'companies', 'northwind', 'company.yaml');
      const base = fs.readFileSync(file, 'utf8');
      assert.deepEqual(loadCompany('northwind', sb.deirHome).prices, {}, 'a new organization');
      fs.writeFileSync(file, `${base}\nprices:\n  opus:   { input: 5,  output: 25 }\n  sonnet: { input: 2.5,  output: 15 }\n  haiku:  { input: 1,  output: 5 }\n`);
      const { prices } = loadCompany('northwind', sb.deirHome);
      assert.deepEqual(prices, { sonnet: { input: 2.5, output: 15 } });
      assert.equal(usageFromTranscript(line('m', 'claude-opus-5-6', { output_tokens: M }), prices).usage.usd, 20);
      assert.equal(usageFromTranscript(line('m', 'claude-sonnet-5-6', { output_tokens: M }), prices).usage.usd, 15);
    } finally {
      sb.cleanup();
    }
  });
});

describe('the cost and the limit of a work item', () => {
  let sb: Sandbox;
  let repo: string;
  let n = 0;
  const token = 'local-token-0123456789';
  const P = '/api/companies/northwind/projects/willow-studio';
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  after(() => sb.cleanup());

  /** One turn that costs `usd` (Opus 5.6 output), then the hook that ends it. */
  const turn = (event: 'stop' | 'subagent-stop', usd: number, input: Record<string, unknown> = {}, cwd = repo) => {
    const file = path.join(sb.dir, `turn-${++n}.jsonl`);
    fs.writeFileSync(file, line(`m${n}`, 'claude-opus-5-6', { input_tokens: 0, output_tokens: usd * 50_000 }));
    const r = hook(sb, event, { session_id: 'chat', [event === 'stop' ? 'transcript_path' : 'agent_transcript_path']: file, ...input }, cwd);
    assert.equal(r.status, 0, r.stderr);
    const e = readLedger(sb.deirHome).at(-1)!;
    return [e.feature, e.agent, e.usd];
  };
  const read = (session = 'chat') => hook(sb, 'pre-tool-use', { session_id: session, tool_name: 'Read', tool_input: { file_path: path.join(repo, 'README.md') } }, repo);
  const send = (method: string, url: string, body?: unknown) =>
    officeApp({ home: sb.deirHome, token }).request(`http://127.0.0.1${url}`, { method, headers: { 'x-deir-token': token, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = async (url: string) => (await (await send('GET', url)).json()) as Record<string, any>;

  it('links spend to the item of the worktree, the session or the project, and to none when there is none', () => {
    assert.deepEqual(turn('stop', 1), [undefined, 'chief-of-staff', 1], 'no item yet');
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    deir(sb, ['feature', 'new', 'Checkout'], { cwd: repo });
    assert.deepEqual(turn('stop', 2), ['checkout', 'chief-of-staff', 2], 'the active item');
    assert.deepEqual(turn('subagent-stop', 3, { agent_type: 'ptah', agent_id: 'a1' }), ['checkout', 'backend-builder', 3], 'a sub-agent');
    recordSession(repo, { id: 'work', kind: 'work', role: 'chief-of-staff', feature: 'contact-form', cwd: repo });
    assert.deepEqual(turn('stop', 4, { session_id: 'work' }), ['contact-form', 'chief-of-staff', 4], "the session's own item");
    const wt = path.join(repo, 'wt');
    fs.mkdirSync(wt);
    registerWorktree(repo, { path: wt, feature: 'contact-form', branch: 'deir/contact-form' });
    assert.deepEqual(turn('stop', 0.5, {}, wt), ['contact-form', 'chief-of-staff', 0.5], "the worktree's item");
    recordSession(repo, { id: 'done', kind: 'work', role: 'chief-of-staff', feature: 'checkout', cwd: repo });
    endSession(repo, 'done', 'merged');
    assert.deepEqual(turn('stop', 0.25), [undefined, 'chief-of-staff', 0.25], 'the active item was merged: chat after it is not its cost');
  });

  it('shows the cost by agent and day, on the project, and in the terminal; older spend stays unlinked', async () => {
    recordSpend(sb.deirHome, { day: '2026-01-05', company: 'northwind', project: 'willow-studio', agent: 'qa', usd: 1.5, input_tokens: 1, output_tokens: 1, source: 'another-tool', feature: 'checkout' });
    for (const url of ['/api/companies/northwind/projects/willow-studio/features/checkout/cost', '/api/projects/willow-studio/features/checkout/cost?org=northwind']) {
      const c = await json(url);
      assert.deepEqual([c.spent_usd, c.max_usd, c.limit_usd, c.can_manage_budget], [6.5, null, null, true], url);
      assert.deepEqual(c.agents.map((a: { role: string; usd: number }) => [a.role, a.usd]), [['backend-builder', 3], ['chief-of-staff', 2], ['qa', 1.5]]);
      assert.deepEqual([c.days.length, c.days[0]], [2, { day: '2026-01-05', usd: 1.5 }]);
    }
    assert.equal((await send('GET', '/api/companies/northwind/projects/willow-studio/features/nope/cost')).status, 404);
    const o = await json(`${P}/overview`);
    assert.deepEqual(o.features.map((f: { slug: string; spent_usd: number }) => [f.slug, f.spent_usd]), [['checkout', 6.5], ['contact-form', 4.5]]);
    assert.equal(o.unlinked_spend_usd, 1.25);
    assert.match(deir(sb, ['budget', '--feature', 'checkout'], { cwd: repo }).stdout, /feature checkout: \$6\.50 in all; unlimited/);
    assert.match(deir(sb, ['budget'], { cwd: repo }).stdout, /not linked to a feature: \$1\.25 in all/);
  });

  it('a limit stops the work on that item only; an approved raise lifts it, and a new limit starts afresh', async () => {
    recordSession(repo, { id: 'other', kind: 'work', role: 'chief-of-staff', feature: 'checkout', cwd: repo });
    const limit = '/api/companies/northwind/projects/willow-studio/features/contact-form/budget';
    assert.equal((await send('PUT', limit, { mode: 'limited' })).status, 400, 'a limit needs an amount');
    assert.equal((await send('PUT', '/api/companies/northwind/projects/willow-studio/features/nope/budget', { mode: 'unlimited' })).status, 404);
    assert.equal((await send('PUT', '/api/projects/willow-studio/features/contact-form/budget?org=northwind', { mode: 'limited', max_usd: 4 })).status, 200);

    const stop = read('work');
    assert.equal(stop.status, 2);
    assert.match(stop.stderr, /budget hard stop: feature contact-form spent \$4\.50 in all \(limit \$4\)/);
    assert.equal(read('other').status, 0, 'another item goes on');
    assert.equal(read('work').status, 2);
    const raises = listApprovals(repo, { status: 'pending' }).filter((a) => a.kind === 'budget');
    assert.deepEqual(raises.map((a) => [a.feature, a.data?.scope, a.data?.add_usd]), [['contact-form', 'feature', 4]], 'one raise waits');
    hook(sb, 'user-prompt-submit', { prompt: 'approve budget' }, repo);
    assert.equal(read('work').status, 0);
    assert.equal((await json('/api/companies/northwind/projects/willow-studio/features/contact-form/cost')).limit_usd, 8);

    assert.equal(deir(sb, ['budget', 'set', 'unlimited', '--feature', 'contact-form'], { cwd: repo, env: { CLAUDECODE: '1' } }).status, 3, 'agents set no limit');
    assert.equal(deir(sb, ['budget', 'set', 'limited', '--feature', 'contact-form', '--max', '4.2'], { cwd: repo }).status, 0);
    assert.equal(read('work').status, 2, 'the raise was for the old limit');
    setFeatureBudget(repo, 'contact-form', undefined);
    assert.equal(read('work').status, 0);
  });
});
