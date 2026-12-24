// Changing a work item's kind before its build starts: from its page or "deir feature kind", by the people who
// approve its criteria and plan. The item starts again from the first step of the new kind's lane: its pending
// approvals are withdrawn (nobody decided them), approvals from before no longer count, its documents are set
// aside; the brief stays. Once the build started it is refused; a docs item until its writer starts. Who set the
// kind is recorded: the person who typed it or said it in chat, else Horus. The server and the phone refusals are in synced-pages and share.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { checkCommand, decide, eventStore, isApproved, listApprovals, loadContext, loadFeature, noteKindOverride, request, updateFeature } from '@deir/core';
import { officeApp } from './office-app.js';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'local-token-0123456789';
const P = '/api/companies/northwind/projects/willow-studio';

describe('changing the kind of a work item', () => {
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
  const dir = (slug: string) => path.join(repo, '.deir/features', slug);

  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    for (const title of ['Fix the send button', 'Checkout', 'Pricing page']) assert.equal(deir(sb, ['feature', 'new', title, '--kind', 'feature'], { cwd: repo }).status, 0);
  });
  after(() => sb.cleanup());

  it('restarts an item on the new lane before its build: approvals withdrawn, earlier ones void, drafts set aside, the brief kept', async () => {
    const slug = 'fix-the-send-button';
    fs.writeFileSync(path.join(dir(slug), 'spec.md'), '# Spec\n\n- AC-1: The button sends the message\n');
    fs.writeFileSync(path.join(dir(slug), 'plan.md'), '# Plan\n\nA new endpoint.\n');
    const ctx = loadContext(repo, sb.deirHome);
    decide(ctx, request(ctx, { kind: 'G1', title: 'Criteria', feature: slug, requested_by: 'product-manager' }).id, 'approved', 'dashboard');
    const g2 = request(ctx, { kind: 'G2', title: 'Plan', feature: slug, requested_by: 'architect' });
    updateFeature(repo, slug, (f) => {
      f.stage = 'plan';
      f.agents = { 'product-manager': { status: 'done', at: f.updated_at }, architect: { status: 'working', at: f.updated_at } };
    });

    const page = (await send('GET', `${P}/features/${slug}`)).body;
    assert.deepEqual([page.can.change_kind, page.kind_change.blocked, typeof page.kind_change.set_by_name], [true, null, 'string'], 'typed with --kind: set by the person');
    assert.deepEqual(page.kind_change.choices.map((c: { kind: string; lane: string; allowed: boolean }) => `${c.kind}:${c.lane}:${c.allowed}`), ['feature:full:true', 'fix:fix:true', 'docs:docs:true', 'design:design:true']);

    const { status, body } = await send('POST', `${P}/features/${slug}/kind`, { kind: 'fix' });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual([body.kind, body.lane, body.stage, body.withdrawn], ['fix', 'fix', 'brief', [g2.id]]);
    const f = loadFeature(repo, slug);
    assert.deepEqual([f.kind, f.lane, f.stage, f.gates, f.agents, f.title], ['fix', 'fix', 'brief', {}, {}, 'Fix the send button']);
    const g2now = listApprovals(repo, { feature: slug }).find((a) => a.id === g2.id)!;
    assert.deepEqual([g2now.status, g2now.decided_by, g2now.source], ['withdrawn', undefined, undefined], 'withdrawn, not decided by anyone');
    assert.ok(!eventStore(repo, sb.deirHome).list({ feature: slug }).some((x) => x.type === 'approval.decided' && (x.data as { id: string }).id === g2.id));
    assert.equal(isApproved(repo, 'G1', slug), false, 'the G1 approved for the earlier lane does not count');
    assert.deepEqual(fs.readdirSync(dir(slug)).sort(), ['brief.md', 'evidence', 'previous']);
    const [setAside] = fs.readdirSync(path.join(dir(slug), 'previous'));
    assert.match(setAside ?? '', /-feature$/);
    assert.deepEqual(fs.readdirSync(path.join(dir(slug), 'previous', setAside!)).sort(), ['plan.md', 'spec.md']);
    const e = eventStore(repo, sb.deirHome).list({ feature: slug }).find((x) => x.type === 'feature.reclassified')!;
    assert.deepEqual([e.actor, (e.data as { to: { kind: string } }).to.kind], ['human:dashboard', 'fix']);

    const after = (await send('GET', `/api/projects/willow-studio/features/${slug}?org=northwind`)).body;
    assert.equal(typeof after.kind_change.set_by_name, 'string');
    assert.ok(after.approvals.find((a: { id: string }) => a.id === g2.id).earlier);
    assert.equal((await send('GET', '/api/approvals?status=withdrawn')).body.length, 1);
    assert.equal((await send('POST', `${P}/features/${slug}/kind`, { kind: 'fix' })).body.error.code, 'kind_unchanged');
    assert.equal((await send('POST', `/api/projects/willow-studio/features/${slug}/kind?org=northwind`, { kind: 'chore' })).status, 400);
  });

  it('refuses once the build started, on the page and in the terminal', async () => {
    updateFeature(repo, 'checkout', (f) => {
      f.stage = 'build';
      f.agents = { 'backend-builder': { status: 'working', at: f.updated_at } };
    });
    const refused = await send('POST', `${P}/features/checkout/kind`, { kind: 'fix' });
    assert.deepEqual([refused.status, refused.body.error.code], [409, 'build_started']);
    const page = (await send('GET', `${P}/features/checkout`)).body;
    assert.equal(page.can.change_kind, false);
    assert.match(page.kind_change.blocked, /past the start of its build/);
    const cli = deir(sb, ['feature', 'kind', 'checkout', 'fix'], { cwd: repo });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /only before the build starts/);
    assert.equal(loadFeature(repo, 'checkout').kind, 'feature');
  });

  it('a docs item can change until its writer starts', async () => {
    assert.equal(deir(sb, ['feature', 'new', 'Install guide', '--kind', 'docs'], { cwd: repo }).status, 0);
    updateFeature(repo, 'install-guide', (f) => {
      f.stage = 'docs';
      f.agents = { 'tech-writer': { status: 'ready', at: f.updated_at } };
    });
    assert.equal((await send('GET', `${P}/features/install-guide`)).body.can.change_kind, true, 'handed to the writer, not started');
    updateFeature(repo, 'install-guide', (f) => {
      f.agents = { 'tech-writer': { status: 'working', at: f.updated_at } };
    });
    assert.equal((await send('POST', `${P}/features/install-guide/kind`, { kind: 'feature' })).body.error.code, 'build_started');
  });

  it('records who set the kind: the person at the terminal or in chat, else Horus', () => {
    const agent = { CLAUDECODE: '1' };
    assert.equal(deir(sb, ['feature', 'new', 'Login fails on Safari'], { cwd: repo }).status, 0);
    assert.equal(deir(sb, ['feature', 'new', 'Footer links', '--kind', 'fix'], { cwd: repo, env: agent }).status, 0);
    noteKindOverride(repo, 'fix');
    assert.equal(deir(sb, ['feature', 'new', 'Header links', '--kind', 'fix'], { cwd: repo, env: agent }).status, 0);
    assert.deepEqual(['login-fails-on-safari', 'footer-links', 'header-links'].map((s) => loadFeature(repo, s).kind_set_by ?? 'horus'), ['horus', 'horus', 'local']);
  });

  it('the terminal command restarts the item for the human only; an agent session and its commands are refused', () => {
    assert.ok(checkCommand('deir feature kind pricing-page design'), 'the guard blocks an agent changing it');
    assert.equal(deir(sb, ['feature', 'kind', 'pricing-page', 'design'], { cwd: repo, env: { CLAUDECODE: '1' } }).status, 3);
    const r = deir(sb, ['feature', 'kind', 'pricing-page', 'design'], { cwd: repo, env: { CLAUDECODE: '' } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pricing-page is now a design on lane design \(was a feature on full\); it starts again at brief/);
    assert.equal(loadFeature(repo, 'pricing-page').kind_set_by, 'local');
  });
});
