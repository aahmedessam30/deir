// Milestone 3, Communications: messages and work spans from the event log (core), and the office routes
// GET /api/communications and /api/communications/threads/:id, with per-project read permission.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import {
  createSession, createUser, decide, eventStore, handoff, loadContext, messagesOf, parseThreadId, postMessage, request, setMember, threadId,
  threadName, workSpansOf, type DeirEvent,
} from '@deir/core';
import { deir, gitRepo, initProject, sandbox, type Sandbox } from './helpers.js';

const at = (min: number) => new Date(Date.UTC(2026, 11, 19, 10, min)).toISOString();

describe('communications: messages from events (core)', () => {
  const events: DeirEvent[] = [
    { at: at(0), type: 'feature.created', actor: 'chief-of-staff', feature: 'contact-form', data: { title: 'Contact form', lane: 'full' } },
    { at: at(1), type: 'handoff', actor: 'chief-of-staff', feature: 'contact-form', data: { from: 'chief-of-staff', to: 'backend-builder', note: 'Build it', files: [], status: 'done' } },
    { at: at(2), type: 'file.write', actor: 'backend-builder', feature: 'contact-form', data: { file: 'plan.md' } },
    { at: at(5), type: 'handoff', actor: 'backend-builder', feature: 'contact-form', data: { from: 'backend-builder', to: 'code-reviewer', note: 'PR #14 ready', files: ['app/Quote.php'], status: 'done' } },
    { at: at(8), type: 'handoff', actor: 'code-reviewer', feature: 'contact-form', data: { from: 'code-reviewer', to: 'backend-builder', note: 'Validate the phone', status: 'done' } },
    { at: at(9), type: 'approval.requested', actor: 'security-reviewer', feature: 'contact-form', data: { id: 'ap-111111', kind: 'G2', title: 'Plan v2' } },
    { at: at(10), type: 'message', actor: 'qa-tester', feature: 'contact-form', data: { kind: 'question', to: 'human', text: 'Is 360 px in scope?' } },
    { at: at(11), type: 'handoff', actor: 'frontend-builder', feature: 'contact-form', data: { from: 'frontend-builder', to: 'chief-of-staff', note: 'Waiting on the API', status: 'blocked' } },
    { at: at(12), type: 'approval.decided', actor: 'human:dashboard', feature: 'contact-form', data: { id: 'ap-111111', kind: 'G2', decision: 'approved', note: 'ok' } },
    { at: at(13), type: 'message', actor: 'code-reviewer', data: { kind: 'review', to: 'backend-builder', text: 'Second pass', thread: 'PR #14' } },
  ];

  it('turns handoffs, reviews, blocks, approvals, decisions and questions into messages with threads', () => {
    const msgs = messagesOf('northwind', 'willow', events, [{ id: 'ap-111111', kind: 'G2', title: 'Plan v2', requested_by: 'security-reviewer', requested_at: at(9), status: 'pending' }]);
    assert.deepEqual(
      msgs.map((m) => m.kind),
      ['status', 'handoff', 'handoff', 'review', 'approval', 'question', 'block', 'decision', 'review'],
      'file events are not messages',
    );
    const [, h1, , review, approval, question, block, decision, named] = msgs;
    assert.equal(h1?.from, 'chief-of-staff');
    assert.equal(h1?.to, 'backend-builder');
    assert.equal(review?.text, 'Validate the phone');
    assert.equal(approval?.to, 'human');
    assert.equal(approval?.needs_you, true, 'pending approval waits on the human');
    assert.equal(question?.needs_you, true, 'nobody answered the question');
    assert.equal(block?.status, 'blocked');
    assert.equal(decision?.from, 'human');
    assert.equal(decision?.to, 'security-reviewer', 'the decision goes back to whoever asked');
    assert.equal(h1?.thread, 'northwind~willow~f.contact-form');
    assert.equal(named?.thread, 'northwind~willow~t.pr-14');
    assert.equal(h1?.id, 'northwind~willow~1', 'the id is the event index');
  });

  it('parses thread ids and refuses anything else', () => {
    assert.deepEqual(parseThreadId('northwind~willow~f.contact-form'), { org: 'northwind', project: 'willow', key: 'f.contact-form', feature: 'contact-form' });
    assert.deepEqual(parseThreadId('_~solo~p'), { org: null, project: 'solo', key: 'p' });
    assert.equal(threadId(null, 'solo', 't.pr-14'), '_~solo~t.pr-14');
    for (const bad of ['', 'a~b', 'A~b~p', 'a~b~x.y', 'a~../b~p', 'a~b~f.', 'a~b~t.-x']) assert.equal(parseThreadId(bad), null, bad);
    assert.equal(threadName(' PR #14 / Review '), 'pr-14-review');
  });

  it('work spans: running from a handoff to the next one, waiting until the human decides, blocked', () => {
    const spans = workSpansOf('northwind', 'willow', events, new Date(at(14)));
    const builder = spans.filter((s) => s.agent === 'backend-builder');
    assert.deepEqual(builder[0], { org: 'northwind', project: 'willow', agent: 'backend-builder', state: 'running', start: at(1), end: at(5), feature: 'contact-form' });
    assert.equal(builder[1]?.state, 'running', 'the review comment hands work back');
    assert.equal(builder[1]?.end, null, 'still working');
    const waiting = spans.find((s) => s.state === 'waiting');
    assert.equal(waiting?.agent, 'security-reviewer');
    assert.equal(waiting?.end, at(12));
    assert.equal(spans.find((s) => s.agent === 'frontend-builder')?.state, 'blocked');
    // An hour later with no sign of life, running work is over at its last signal.
    const later = workSpansOf('northwind', 'willow', events, new Date(Date.parse(at(13)) + 3600_000));
    assert.notEqual(later.filter((s) => s.agent === 'backend-builder')[1]?.end, null);
  });

  it('postMessage checks its input', () => {
    const sb = sandbox();
    try {
      const repo = initProject(sb);
      assert.throws(() => postMessage(repo, { from: 'qa-tester', kind: 'shout' as never, text: 'x' }), /kind must be/);
      assert.throws(() => postMessage(repo, { from: 'qa-tester', kind: 'question', text: '  ' }), /text is required/);
      const e = postMessage(repo, { from: 'qa-tester', to: 'human', kind: 'question', text: 'Ok?', feature: 'f', files: ['a.ts'] });
      assert.equal(e.type, 'message');
      assert.deepEqual(eventStore(repo).list({ type: 'message' }).at(-1)?.data, { kind: 'question', text: 'Ok?', to: 'human', files: ['a.ts'] });
    } finally {
      sb.cleanup();
    }
  });
});

describe('communications: office routes', () => {
  let sb: Sandbox;
  let repo: string;
  let other: string;
  const token = 'test-token-0123456789';
  const headers = { 'x-deir-token': token };
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    other = gitRepo(sb, 'sinai-api');
    deir(sb, ['init', '--company', 'sinai-soft', '--project', 'sinai-api'], { cwd: other });
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    const ctx = loadContext(repo, sb.deirHome);
    handoff(ctx, { feature: 'contact-form', from: 'horus', to: 'isis', note: 'Write the spec' });
    request(ctx, { kind: 'G1', feature: 'contact-form', title: 'Spec for Contact form', requested_by: 'product-manager' });
    postMessage(repo, { from: 'qa-tester', to: 'human', kind: 'question', text: 'Is 360 px in scope?', feature: 'contact-form' });
    postMessage(repo, { from: 'code-reviewer', to: 'backend-builder', kind: 'review', text: 'Add a phone rule', feature: 'contact-form', files: ['app/Http/Controllers/QuoteRequestController.php:42'] });
    const tctx = loadContext(other, sb.deirHome);
    postMessage(other, { from: 'backend-builder', to: 'architect', kind: 'question', text: 'Queue or cron?' });
    void tctx;
  });
  after(() => sb.cleanup());

  const local = () => officeApp({ home: sb.deirHome, token, pollMs: 20 });
  type List = {
    messages: { id: string; kind: string; from: string; to: string | null; thread: string; project: string; needs_you?: boolean }[];
    approvals: { id: string; canDecide: boolean }[];
    agents: { key: string; name: string }[];
    projects: { id: string; features: { slug: string; title: string }[] }[];
    spans: { agent: string; state: string }[];
    history: { total: number };
  };

  it('lists the messages of every readable project, with approvals, roster and filter options, and filters by organization, project, agent, kind and time', async () => {
    const res = await local().request('http://127.0.0.1/api/communications', { headers });
    assert.equal(res.status, 200);
    const body = (await res.json()) as List;
    const kinds = body.messages.map((m) => `${m.project}:${m.kind}:${m.from}>${m.to}`);
    assert.ok(kinds.includes('willow-studio:handoff:chief-of-staff>product-manager'), kinds.join(' '));
    assert.ok(kinds.includes('willow-studio:approval:product-manager>human'));
    assert.ok(kinds.includes('willow-studio:question:qa-tester>human'));
    assert.ok(kinds.includes('willow-studio:review:code-reviewer>backend-builder'));
    assert.ok(kinds.includes('sinai-api:question:backend-builder>architect'));
    assert.equal(body.approvals.length, 1);
    assert.equal(body.approvals[0]?.canDecide, true);
    assert.equal(body.agents.find((a) => a.key === 'chief-of-staff')?.name, 'Horus');
    assert.deepEqual(body.projects.find((p) => p.id === 'willow-studio')?.features, [{ slug: 'contact-form', title: 'Contact form' }]);
    assert.ok(body.spans.some((s) => s.agent === 'product-manager' && s.state === 'running'));
    assert.ok(body.spans.some((s) => s.agent === 'product-manager' && s.state === 'waiting'));

    // Filters: organization, project, agent, kind and time.
    const get = async (q: string) => (await (await local().request(`http://127.0.0.1/api/communications?${q}`, { headers })).json()) as List;
    assert.ok((await get('org=sinai-soft')).messages.every((m) => m.project === 'sinai-api'));
    assert.equal((await get('org=none')).messages.length, 0);
    assert.ok((await get('project=willow-studio&agent=qa-tester')).messages.every((m) => m.from === 'qa-tester' || m.to === 'qa-tester'));
    assert.ok((await get('kinds=review')).messages.every((m) => m.kind === 'review'));
    const future = await get(`since=${encodeURIComponent(new Date(Date.now() + 3600_000).toISOString())}`);
    assert.equal(future.messages.length, 0);
    assert.ok(future.history.total > 0, 'history counts what the window leaves out');
    assert.equal((await local().request('http://127.0.0.1/api/communications?kinds=shout', { headers })).status, 400);
    assert.equal((await local().request('http://127.0.0.1/api/communications?since=yesterday', { headers })).status, 400);
  });

  it('serves a thread in order, and refuses bad or unknown ids', async () => {
    const id = 'northwind~willow-studio~f.contact-form';
    const res = await local().request(`http://127.0.0.1/api/communications/threads/${encodeURIComponent(id)}`, { headers });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { thread: { title: string; participants: string[] }; messages: { at: string; kind: string }[]; approvals: unknown[] };
    assert.equal(body.thread.title, 'Contact form');
    assert.deepEqual(body.messages.map((m) => m.kind).filter((k) => k !== 'status'), ['handoff', 'approval', 'question', 'review']);
    assert.ok(body.messages.every((m, i, all) => i === 0 || (all[i - 1]?.at ?? '') <= m.at), 'oldest first');
    assert.ok(body.thread.participants.includes('human'));
    assert.equal(body.approvals.length, 1);
    assert.equal((await local().request('http://127.0.0.1/api/communications/threads/nope', { headers })).status, 400);
    assert.equal((await local().request(`http://127.0.0.1/api/communications/threads/${encodeURIComponent('northwind~missing~p')}`, { headers })).status, 404);
  });

  it('server mode: a person sees only the projects they can read', async () => {
    const owner = createUser({ name: 'Owner', email: 'owner@example.com', password: 'owner-password-1', workspaceOwner: true }, sb.deirHome);
    const sinaiOnly = createUser({ name: 'Taha', email: 'taha@example.com', password: 'taha-password-1' }, sb.deirHome);
    const outsider = createUser({ name: 'Out', email: 'out@example.com', password: 'outsider-password' }, sb.deirHome);
    setMember('sinai-soft', sinaiOnly.id, 'viewer', sb.deirHome);
    const app = officeApp({ home: sb.deirHome, mode: 'server' });
    const cookie = (id: string) => `deir_session=${createSession(id, sb.deirHome).token}`;
    const get = (url: string, id: string) => app.request(`http://office.test${url}`, { headers: { cookie: cookie(id) } });

    const all = (await (await get('/api/communications', owner.id)).json()) as List;
    assert.ok(all.messages.some((m) => m.project === 'willow-studio'));

    const mine = (await (await get('/api/communications', sinaiOnly.id)).json()) as List;
    assert.ok(mine.messages.length > 0);
    assert.ok(mine.messages.every((m) => m.project === 'sinai-api'), 'no events of a project they cannot read');
    assert.equal(mine.approvals.length, 0);
    assert.deepEqual(mine.projects.map((p) => p.id), ['sinai-api']);
    assert.equal((await get('/api/communications?org=northwind', sinaiOnly.id)).status, 403);
    assert.equal((await get(`/api/communications/threads/${encodeURIComponent('northwind~willow-studio~f.contact-form')}`, sinaiOnly.id)).status, 403);

    const none = (await (await get('/api/communications', outsider.id)).json()) as List;
    assert.equal(none.messages.length, 0);
    assert.equal(none.projects.length, 0);
    assert.equal((await app.request('http://office.test/api/communications')).status, 401, 'login required');
  });

  it('a decided approval shows as a decision back to whoever asked, and no longer waits', async () => {
    const ctx = loadContext(repo, sb.deirHome);
    const res0 = (await (await local().request('http://127.0.0.1/api/communications', { headers })).json()) as { approvals: { id: string }[] };
    const id = res0.approvals[0]?.id ?? '';
    decide(ctx, id, 'approved', 'dashboard', 'go');
    const body = (await (await local().request('http://127.0.0.1/api/communications?project=willow-studio', { headers })).json()) as List;
    const decision = body.messages.find((m) => m.kind === 'decision');
    assert.equal(decision?.from, 'human');
    assert.equal(decision?.to, 'product-manager');
    assert.equal(body.messages.find((m) => m.kind === 'approval')?.needs_you, undefined);
    assert.equal(body.approvals.length, 0);
  });
});
