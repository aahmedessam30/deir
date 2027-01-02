// The Features page on a laptop: one list of every item, one item's criteria with their verdicts and rounds,
// one approval that records the pending G1 and G2 each as itself (the design gate apart), changing a criterion
// while it is a draft (written to the spec), and three more rounds for a stopped run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { eventStore, listApprovals, loadContext, request, updateFeature } from '@deir/core';
import { officeApp } from './office-app.js';
import { deir, designFiles, initProject, lookedAt, sandbox, writeFiles, type Sandbox } from './helpers.js';

const token = 'local-token-0123456789';
const P = '/api/companies/northwind/projects/willow-studio';
const ITEM = `${P}/features/contact-form`;

describe('the Features page on a laptop', () => {
  let sb: Sandbox;
  let repo: string;
  const send = async (method: string, url: string, body?: unknown) => {
    const res = await officeApp({ home: sb.deirHome, token }).request(`http://127.0.0.1${url}`, {
      method,
      headers: { 'x-deir-token': token, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> };
  };
  const spec = () => fs.readFileSync(path.join(repo, '.deir/features/contact-form/spec.md'), 'utf8');

  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    assert.equal(deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo, env: { CLAUDECODE: '1' } }).status, 0);
    assert.equal(deir(sb, ['feature', 'new', 'Checkout'], { cwd: repo, env: { CLAUDECODE: '' } }).status, 0);
    fs.writeFileSync(path.join(repo, '.deir/features/contact-form/spec.md'), '# Spec\n\nA visitor writes to the studio.\n\n- AC-1: A visitor can send a message\n- AC-2: The studio gets it by email\n');
    writeFiles(repo, designFiles('contact-form'));
    lookedAt(repo, 'contact-form');
    const ctx = loadContext(repo, sb.deirHome);
    for (const kind of ['G1', 'G2', 'GD'] as const) request(ctx, { kind, title: `${kind} of the contact form`, feature: 'contact-form', requested_by: 'architect' });
  });
  after(() => sb.cleanup());

  it('lists every item with where it was started and what waits for the person', async () => {
    const { status, body } = await send('GET', '/api/features');
    assert.equal(status, 200);
    const bySlug = Object.fromEntries(body.features.map((f: { slug: string }) => [f.slug, f]));
    assert.deepEqual([bySlug['contact-form'].origin, bySlug.checkout.origin], ['claude_code', 'terminal']);
    assert.deepEqual(bySlug['contact-form'].waiting.map((w: { kind: string }) => w.kind).sort(), ['G1', 'G2', 'GD']);
    assert.deepEqual(bySlug['contact-form'].criteria, { total: 2, passed: 0, failed: 0, open: ['AC-1', 'AC-2'], failing: [], untested: 2 });
    assert.deepEqual(body.projects.map((p: { id: string }) => p.id), ['willow-studio']);
  });

  it('changes, adds and removes a criterion of a draft in its spec', async () => {
    assert.equal((await send('POST', `${ITEM}/criteria`, { id: 'AC-2', text: 'The studio gets it by email within a minute' })).status, 200);
    assert.equal((await send('POST', `/api/projects/willow-studio/features/contact-form/criteria?org=northwind`, { text: 'The form works with the keyboard only' })).status, 200);
    assert.equal((await send('POST', `${ITEM}/criteria`, { id: 'AC-1', text: null })).status, 200);
    assert.match(spec(), /A visitor writes to the studio\.\n\n- AC-1: The studio gets it by email within a minute\n- AC-2: The form works with the keyboard only\n/);
    assert.equal((await send('POST', `${ITEM}/criteria`, { id: 'AC-9', text: 'x' })).status, 400);
    assert.equal((await send('POST', `${ITEM}/criteria`, { text: '' })).status, 400);
    assert.ok(eventStore(repo, sb.deirHome).list({ feature: 'contact-form' }).some((e) => e.type === 'criteria.edited'));

    const item = (await send('GET', '/api/companies/northwind/projects/willow-studio/features/contact-form')).body;
    assert.deepEqual(item.facts.criteria.map((c: { id: string; text: string }) => `${c.id} ${c.text}`), ['AC-1 The studio gets it by email within a minute', 'AC-2 The form works with the keyboard only']);
    assert.deepEqual([item.text_shared, item.synced, item.can], [true, false, { approve: true, edit_criteria: true, resume: false, change_kind: true }]);
  });

  it('approves the criteria and the plan with one decision: each its own approval, the design gate apart', async () => {
    const { status, body } = await send('POST', '/api/companies/northwind/projects/willow-studio/features/contact-form/approve', { decision: 'approve', note: 'Looks right' });
    assert.equal(status, 200);
    assert.deepEqual(body.decided.map((a: { kind: string; status: string }) => `${a.kind}:${a.status}`), ['G1:approved', 'G2:approved']);
    const gates = Object.fromEntries(listApprovals(repo, { feature: 'contact-form' }).map((a) => [a.kind, a.status]));
    assert.deepEqual(gates, { G1: 'approved', G2: 'approved', GD: 'pending' });
    const decided = eventStore(repo, sb.deirHome).list({ feature: 'contact-form' }).filter((e) => e.type === 'approval.decided');
    assert.equal(decided.length, 2);
    assert.equal((await send('POST', `${ITEM}/approve`, { decision: 'approve' })).body.error.code, 'nothing_to_approve');
    assert.equal((await send('POST', '/api/projects/willow-studio/features/contact-form/approve?org=northwind', { decision: 'maybe' })).status, 400);

    const locked = await send('POST', `${ITEM}/criteria`, { id: 'AC-1', text: 'Changed after approval' });
    assert.deepEqual([locked.status, locked.body.error.code], [409, 'criteria_locked']);
  });

  it('gives a stopped run three more rounds, and only a stopped one', async () => {
    assert.equal((await send('POST', `${ITEM}/resume`)).body.error.code, 'run_not_stopped');
    const at = new Date().toISOString();
    updateFeature(repo, 'contact-form', (f) => {
      f.run = {
        tests: {}, red: {}, edits: [], reviews: {}, fixing: true, limit: 3, stopped: { at, reason: 'three failed rounds' },
        rounds: [1, 2, 3].map((round) => ({ round, result: 'FAIL' as const, at, fails: [{ ac: 'AC-1', by: 'qa-tester', reason: 'The email never leaves' }] })),
      };
    });
    const item = (await send('GET', ITEM)).body;
    assert.deepEqual([item.stopped, item.failed_rounds, item.criteria.failing, item.can.resume], [true, 3, ['AC-1'], true]);
    assert.equal(item.facts.rounds[2].fails[0].reason, 'The email never leaves');
    const { status, body } = await send('POST', `/api/projects/willow-studio/features/contact-form/resume?org=northwind`);
    assert.deepEqual([status, body.limit], [200, 6]);
    assert.equal((await send('GET', ITEM)).body.stopped, false);
    assert.equal((await send('GET', '/api/projects/willow-studio/features/nope?org=northwind')).status, 404);
  });
});
