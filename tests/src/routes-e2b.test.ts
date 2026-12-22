// The screens' views (home, activity, an organization's overview) and one project's routes, for
// both scopes (/api/companies/<org>/projects/<id> and /api/projects/<id>?org=), answered by Nest: the files,
// the overview, a feature's graph, the flow choice and a feature's preview link.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, loadFeature, loadProject, setMember } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e2b-token-0123456789abcdef0123';
const local = 'http://127.0.0.1';
const read = { 'x-deir-token': token };
const write = { ...read, 'content-type': 'application/json', origin: local };
const org = `${local}/api/companies/northwind/projects/willow-studio`;
const one = `${local}/api/projects/willow-studio`;

describe('E2b routes are answered by Nest', () => {
  it('lists them as moved, for both project scopes', () => {
    for (const p of ['/api/home', '/api/activity?limit=5', '/api/companies/northwind/overview']) assert.ok(isApiRoute('GET', p), p);
    for (const [m, p] of [
      ['GET', '/api/companies/northwind/projects/willow-studio'],
      ['GET', '/api/projects/willow-studio'],
      ['GET', '/api/companies/northwind/projects/willow-studio/overview'],
      ['GET', '/api/projects/willow-studio/overview'],
      ['GET', '/api/companies/northwind/projects/willow-studio/features/contact-form/graph'],
      ['GET', '/api/projects/willow-studio/features/contact-form/graph'],
      ['POST', '/api/companies/northwind/projects/willow-studio/flows'],
      ['POST', '/api/projects/willow-studio/flows'],
      ['POST', '/api/companies/northwind/projects/willow-studio/features/contact-form/preview'],
      ['POST', '/api/projects/willow-studio/features/contact-form/preview'],
    ] as const) assert.ok(isApiRoute(m, p), `${m} ${p}`);
  });
});

describe('the views and a project in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb);
    const r = deir(sb, ['feature', 'new', 'Contact form', '--slug', 'contact-form'], { cwd: root });
    if (r.status !== 0) throw new Error(r.stderr);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('home: stats, organizations with their projects, and the latest activity', async () => {
    const h = (await (await app.request(`${local}/api/home`, { headers: read })).json()) as {
      mode: string; stats: { in_progress: number }; organizations: { id: string; projects: { id: string }[] }[]; activity: { project: string }[]; can_add_org: boolean;
    };
    assert.equal(h.mode, 'local');
    assert.equal(h.stats.in_progress, 1);
    assert.deepEqual(h.organizations.map((o) => [o.id, o.projects.map((p) => p.id)]), [['northwind', ['willow-studio']]]);
    assert.ok(h.activity.some((e) => e.project === 'willow-studio'));
    assert.equal(h.can_add_org, true);
  });

  it('activity filters by organization, project and feature, newest first', async () => {
    const all = (await (await app.request(`${local}/api/activity?org=northwind&project=willow-studio&limit=50`, { headers: read })).json()) as { events: { at: string; feature?: string; feature_title: string | null }[] };
    assert.ok(all.events.length > 0);
    assert.deepEqual([...all.events].sort((a, b) => b.at.localeCompare(a.at)), all.events);
    const f = (await (await app.request(`${local}/api/activity?feature=contact-form`, { headers: read })).json()) as { events: { feature?: string }[] };
    assert.ok(f.events.length > 0 && f.events.every((e) => e.feature === 'contact-form'));
    const none = (await (await app.request(`${local}/api/activity?org=none`, { headers: read })).json()) as { events: unknown[] };
    assert.deepEqual(none.events, []);
  });

  it("an organization's overview; 404 for an unknown or unsafe id", async () => {
    const o = (await (await app.request(`${local}/api/companies/northwind/overview`, { headers: read })).json()) as { id: string; can_add_project: boolean; departments: { agents: { working: unknown[] }[] }[] };
    assert.equal(o.id, 'northwind');
    assert.equal(o.can_add_project, true);
    assert.ok(o.departments.length > 0);
    assert.equal((await app.request(`${local}/api/companies/nope/overview`, { headers: read })).status, 404);
    assert.equal((await app.request(`${local}/api/companies/..%2Fx/overview`, { headers: read })).status, 404);
  });

  it("the project's files and overview, the same through both scopes", async () => {
    const a = (await (await app.request(org, { headers: read })).json()) as { org: string; features: { slug: string }[] };
    const b = (await (await app.request(`${one}?org=northwind`, { headers: read })).json()) as { org: string; features: { slug: string }[] };
    assert.equal(a.org, 'northwind');
    assert.deepEqual(a, b);
    assert.deepEqual(a.features.map((f) => f.slug), ['contact-form']);
    const ov = (await (await app.request(`${org}/overview`, { headers: read })).json()) as { project: { id: string }; agents: { role: string; department_id: string }[]; can: { manage_budget: boolean }; lanes: unknown[] };
    assert.equal(ov.project.id, 'willow-studio');
    assert.ok(ov.agents.some((x) => x.role === 'chief-of-staff' && x.department_id === 'leadership'));
    assert.equal(ov.can.manage_budget, true);
    assert.ok(ov.lanes.length > 0);
    assert.equal((await app.request(`${one}/overview?org=northwind`, { headers: read })).status, 200);
    assert.equal((await app.request(`${local}/api/companies/northwind/projects/nope/overview`, { headers: read })).status, 404);
  });

  it("a feature's graph; 404 for an unknown feature", async () => {
    const g = await app.request(`${org}/features/contact-form/graph`, { headers: read });
    assert.equal(g.status, 200);
    assert.equal(typeof (await g.json()), 'object');
    assert.equal((await app.request(`${one}/features/contact-form/graph?org=northwind`, { headers: read })).status, 200);
    const none = await app.request(`${org}/features/nope/graph`, { headers: read });
    assert.equal(none.status, 404);
    assert.deepEqual(await none.json(), { error: { code: 'not_found', message: 'no feature nope' } });
  });

  it('saves the flow choice; a bad one is 400', async () => {
    const ok = await app.request(`${org}/flows`, { method: 'POST', headers: write, body: JSON.stringify({ flow: 'fix', mode: 'repo' }) });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, flow: 'fix', mode: 'repo' });
    assert.equal(loadProject(root).flows?.fix, 'repo');
    assert.equal((await app.request(`${one}/flows?org=northwind`, { method: 'POST', headers: write, body: JSON.stringify({ flow: 'feature', mode: 'merge' }) })).status, 200);
    const bad = await app.request(`${org}/flows`, { method: 'POST', headers: write, body: JSON.stringify({ flow: 'docs', mode: 'repo' }) });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: { code: 'bad_request', message: 'flow (feature|fix) and mode (deir|repo|merge) are required' } });
  });

  it("sets and clears a feature's preview link; only http(s)", async () => {
    const set = await app.request(`${org}/features/contact-form/preview`, { method: 'POST', headers: write, body: JSON.stringify({ url: 'https://preview.example.com/contact' }) });
    assert.equal(set.status, 200);
    assert.deepEqual(await set.json(), { ok: true, preview_url: 'https://preview.example.com/contact' });
    assert.equal(loadFeature(root, 'contact-form').preview_url, 'https://preview.example.com/contact');
    const bad = await app.request(`${one}/features/contact-form/preview?org=northwind`, { method: 'POST', headers: write, body: JSON.stringify({ url: 'javascript:alert(1)' }) });
    assert.equal(bad.status, 400);
    const clear = await app.request(`${org}/features/contact-form/preview`, { method: 'POST', headers: write, body: JSON.stringify({ url: '' }) });
    assert.deepEqual(await clear.json(), { ok: true, preview_url: null });
  });
});

describe('a project in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let member: string;
  let outsider: string;
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    initProject(sb);
    const m = createUser({ name: 'Willow Lee', email: 'willow@example.com', password: 'a-long-password-2' }, sb.deirHome);
    const o = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-3' }, sb.deirHome);
    setMember('northwind', m.id, 'member', sb.deirHome);
    member = `deir_session=${createSession(m.id, sb.deirHome).token}`;
    outsider = `deir_session=${createSession(o.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('a member reads the project but cannot change its flows; someone outside sees nothing', async () => {
    const url = `${base}/api/companies/northwind/projects/willow-studio`;
    assert.equal((await app.request(`${url}/overview`, { headers: { cookie: member } })).status, 200);
    const flows = await app.request(`${url}/flows`, { method: 'POST', headers: { cookie: member, 'content-type': 'application/json', origin: base }, body: JSON.stringify({ flow: 'fix', mode: 'repo' }) });
    assert.equal(flows.status, 403);
    assert.equal((await app.request(url, { headers: { cookie: outsider } })).status, 403);
    const home = (await (await app.request(`${base}/api/home`, { headers: { cookie: outsider } })).json()) as { organizations: unknown[]; can_add_org: boolean };
    assert.deepEqual(home.organizations, []);
    assert.equal(home.can_add_org, false);
  });
});
