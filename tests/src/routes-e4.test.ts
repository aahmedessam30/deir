// Budgets, answered by Nest. Today's spend with each project's check, the budget screen, and
// setting a budget for an organization or a project (both scopes): 400 for a bad budget, 404 for an unknown
// one, 403 for someone who is not the owner.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, findProjectEntry, loadCompany, recordSpend, setMember } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e4-token-0123456789abcdef01234';
const local = 'http://127.0.0.1';
const read = { 'x-deir-token': token };
const write = { ...read, 'content-type': 'application/json', origin: local };
const limited = JSON.stringify({ mode: 'limited', monthly_usd: 50, daily_usd: 5 });

describe('E4 routes are answered by Nest', () => {
  it('lists them as moved', () => {
    for (const [m, p] of [
      ['GET', '/api/budget'],
      ['GET', '/api/budget/overview'],
      ['PUT', '/api/companies/northwind/budget'],
      ['PUT', '/api/companies/northwind/projects/willow-studio/budget'],
      ['PUT', '/api/projects/willow-studio/budget'],
      ['DELETE', '/api/companies/northwind/projects/willow-studio/budget'],
      ['DELETE', '/api/projects/willow-studio/budget'],
    ] as const) assert.ok(isApiRoute(m, p), `${m} ${p}`);
  });
});

describe('budgets in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  before(() => {
    sb = sandbox();
    initProject(sb);
    recordSpend(sb.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'chief-of-staff', usd: 1.25, input_tokens: 1, output_tokens: 1, source: 'test' });
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it("today's spend and every project's check", async () => {
    const b = (await (await app.request(`${local}/api/budget`, { headers: read })).json()) as { today: { project: string; usd: number }[]; organizations: { company: string }[]; projects: { project: string; ok: boolean }[] };
    assert.ok(b.today.some((r) => r.project === 'willow-studio' && r.usd === 1.25));
    assert.deepEqual(b.organizations.map((o) => o.company), ['northwind']);
    assert.deepEqual(b.projects.map((p) => [p.project, p.ok]), [['willow-studio', true]]);
  });

  it('the budget screen: totals, organizations with projects and agents', async () => {
    const o = (await (await app.request(`${local}/api/budget/overview`, { headers: read })).json()) as {
      days_in_month: number; totals: { spend_today_usd: number; limits_set: number }; organizations: { id: string; projects: { id: string; agents: { role: string; spent_today_usd: number }[] }[] }[];
    };
    assert.ok(o.days_in_month >= 28);
    assert.equal(o.totals.spend_today_usd, 1.25);
    assert.equal(o.totals.limits_set, 0);
    const p = o.organizations[0]?.projects[0];
    assert.equal(p?.id, 'willow-studio');
    assert.equal(p?.agents.find((a) => a.role === 'chief-of-staff')?.spent_today_usd, 1.25);
  });

  it("sets an organization's budget; a bad one is 400, an unknown organization 404", async () => {
    const ok = await app.request(`${local}/api/companies/northwind/budget`, { method: 'PUT', headers: write, body: limited });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { budget: { mode: string } }).budget.mode, 'limited');
    assert.equal(loadCompany('northwind', sb.deirHome).budget.monthly_usd, 50);
    const bad = await app.request(`${local}/api/companies/northwind/budget`, { method: 'PUT', headers: write, body: '{}' });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: { code: 'bad_request', message: 'budget.mode must be unlimited or limited' } });
    assert.equal((await app.request(`${local}/api/companies/nope/budget`, { method: 'PUT', headers: write, body: limited })).status, 404);
  });

  it("sets and clears a project's budget through both scopes", async () => {
    const set = await app.request(`${local}/api/companies/northwind/projects/willow-studio/budget`, { method: 'PUT', headers: write, body: limited });
    assert.equal(set.status, 200);
    assert.equal(findProjectEntry('northwind', 'willow-studio', sb.deirHome)?.budget?.mode, 'limited');
    const clear = await app.request(`${local}/api/projects/willow-studio/budget?org=northwind`, { method: 'DELETE', headers: write });
    assert.equal(clear.status, 200);
    assert.deepEqual(await clear.json(), { ok: true, message: 'the project now uses its project.yaml budget, or none (unlimited)' });
    assert.equal(findProjectEntry('northwind', 'willow-studio', sb.deirHome)?.budget, undefined);
    assert.equal((await app.request(`${local}/api/projects/willow-studio/budget?org=northwind`, { method: 'PUT', headers: write, body: limited })).status, 200);
    assert.equal((await app.request(`${local}/api/companies/northwind/projects/willow-studio/budget`, { method: 'DELETE', headers: write })).status, 200);
    assert.equal((await app.request(`${local}/api/companies/northwind/projects/nope/budget`, { method: 'PUT', headers: write, body: limited })).status, 404);
  });
});

describe('budgets in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let member: string;
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    initProject(sb);
    const m = createUser({ name: 'Willow Lee', email: 'willow@example.com', password: 'a-long-password-2' }, sb.deirHome);
    setMember('northwind', m.id, 'member', sb.deirHome);
    member = `deir_session=${createSession(m.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('a member reads the budgets but cannot change them', async () => {
    assert.equal((await app.request(`${base}/api/budget/overview`, { headers: { cookie: member } })).status, 200);
    const w = { cookie: member, 'content-type': 'application/json', origin: base };
    assert.equal((await app.request(`${base}/api/companies/northwind/budget`, { method: 'PUT', headers: w, body: limited })).status, 403);
    assert.equal((await app.request(`${base}/api/companies/northwind/projects/willow-studio/budget`, { method: 'PUT', headers: w, body: limited })).status, 403);
    assert.equal((await app.request(`${base}/api/companies/northwind/projects/willow-studio/budget`, { method: 'DELETE', headers: w })).status, 403);
  });
});
