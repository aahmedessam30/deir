// M2 dashboard routes: home summary, activity, organization and project overviews, budget overview with
// set/clear at both levels, skills registry (swap and add create a pending "skill" approval, decided from
// the dashboard), settings, templates and creating an organization. Every route keeps the token (local)
// or session, Origin and role checks (server).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it, type TestContext } from 'node:test';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { createSession, createUser, listApprovals, recordSpend, loadCompany, readLock, setMember, setProjectMember } from '@deir/core';
import { deir, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const token = 'm2-token-0123456789abcdef';
const local = 'http://127.0.0.1:4417';
const base = 'http://office.test';
const headers = { 'x-deir-token': token, 'content-type': 'application/json' };

type Json = Record<string, unknown> & { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function ledger(sb: Sandbox, rows: { company: string; project: string; agent: string; usd: number; day?: string }[]): void {
  const day = new Date();
  const today = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  for (const r of rows) recordSpend(sb.deirHome, { day: r.day ?? today, company: r.company, project: r.project, agent: r.agent, usd: r.usd, input_tokens: 10, output_tokens: 5, source: 'test' });
}

const SPENT = [
  { company: 'northwind', project: 'willow-studio', agent: 'backend-builder', usd: 4.1 },
  { company: 'northwind', project: 'willow-studio', agent: 'chief-of-staff', usd: 1.2 },
];

describe('M2 routes: local mode', () => {
  let sb: Sandbox;
  let repo: string;
  let app: OfficeTestApp;
  const get = async (p: string): Promise<Json> => {
    const res = await app.request(`${local}${p}`, { headers });
    assert.equal(res.status, 200, `${p}: ${await res.clone().text()}`);
    return (await res.json()) as Json;
  };
  const send = (method: string, p: string, body?: unknown) => app.request(`${local}${p}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    deir(sb, ['handoff', '--feature', 'contact-form', '--from', 'horus', '--to', 'thoth'], { cwd: repo });
    deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'contact-form', '--title', 'Contact form: spec v1'], { cwd: repo });
    deir(sb, ['feature', 'new', 'Project gallery'], { cwd: repo });
    deir(sb, ['handoff', '--feature', 'project-gallery', '--from', 'horus', '--to', 'thoth', '--status', 'blocked', '--note', 'needs photos'], { cwd: repo });
    // A planned project with no clone, registered from a workspace file.
    const ws = path.join(sb.dir, 'ws.yaml');
    writeFiles(sb.dir, { 'ws.yaml': 'organizations:\n  - id: northwind\n    name: Northwind\n    projects:\n      - id: northwind-web\n        name: Northwind website\n        status: planned\n        repo: { url: https://git.example.com/k/web }\n' });
    assert.equal(deir(sb, ['workspace', 'import', ws], { cwd: sb.dir }).status, 0);
    ledger(sb, SPENT);
    app = officeApp({ home: sb.deirHome, token, pollMs: 20 });
  });
  after(() => sb.cleanup());

  it('every M2 route and the placeholder index need the token, and the Host check holds', async () => {
    for (const p of ['/api/home', '/api/activity', '/api/templates', '/api/budget/overview', '/api/skills', '/api/settings', '/api/companies/northwind/overview', '/api/companies/northwind/projects/willow-studio/overview']) {
      assert.equal((await app.request(`${local}${p}`)).status, 403, p);
      assert.equal((await app.request(`http://evil.example${p}`, { headers })).status, 403, `${p} host`);
    }
    const viaQuery = await app.request(`${local}/api/companies?token=${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'x', name: 'X' }) });
    assert.equal(viaQuery.status, 403, 'writes need the header');
    // Without a dashboard build, the placeholder index needs the token too.
    const bare = officeApp({ home: sb.deirHome, token, webDir: null });
    assert.equal((await bare.request(`${local}/`)).status, 403);
    assert.equal((await bare.request(`${local}/?token=${token}`)).status, 200);
  });

  it('home: stat counts, what needs you, who works, organizations with projects, activity filtered by project and feature', async () => {
    const h = await get('/api/home');
    assert.equal(h.mode, 'local');
    assert.equal(h.stats.in_progress, 2);
    assert.equal(h.stats.waiting_on_you, 1);
    assert.equal(h.stats.gates_waiting, 1);
    assert.equal(h.stats.blocked, 1);
    assert.deepEqual(h.stats.blocked_projects, ['willow-studio']);
    assert.equal(h.stats.spend_today_usd, 5.3);
    assert.equal(h.stats.spend_month_usd, 5.3);
    assert.equal(h.stats.agents_working, 1, 'Thoth holds the contact form');
    const [a] = h.needs_you.approvals;
    assert.equal(a.kind, 'G1');
    assert.equal(a.canDecide, true);
    assert.equal(a.org_name, 'Northwind');
    assert.equal(a.feature_title, 'Contact form');
    assert.equal(h.needs_you.blocked[0].note, 'needs photos');
    assert.equal(h.working[0].name, 'Thoth');
    const northwind = h.organizations.find((o: Json) => o.id === 'northwind');
    assert.deepEqual(northwind.projects.map((p: Json) => p.id).sort(), ['northwind-web', 'willow-studio']);
    const web = northwind.projects.find((p: Json) => p.id === 'northwind-web');
    assert.equal(web.cloned, false);
    assert.equal(web.initialized, false);
    assert.equal(web.registry_status, 'planned');
    assert.equal(northwind.budget.mode, 'unlimited', 'no default budget');
    assert.ok(h.activity.length > 0);
    assert.ok(h.activity.every((e: Json, i: number, all: Json[]) => i === 0 || all[i - 1].at >= e.at), 'newest first');
    assert.equal(h.can_add_org, true);

    // Activity filters by project and feature.
    const all = await get('/api/activity?project=willow-studio&limit=100');
    assert.ok(all.events.length >= 4);
    const one = await get('/api/activity?project=willow-studio&feature=project-gallery');
    assert.ok(one.events.length > 0 && one.events.every((e: Json) => e.feature === 'project-gallery'));
    assert.deepEqual((await get('/api/activity?org=none')).events, []);
  });

  it('organization and project overviews (404 for an unknown one)', async () => {
    const o = await get('/api/companies/northwind/overview');
    assert.equal(o.departments.length, 7);
    const thoth = o.departments.flatMap((d: Json) => d.agents).find((a: Json) => a.name === 'Thoth');
    assert.equal(thoth.working[0].feature, 'contact-form');
    assert.equal(o.spent_month_usd, 5.3);
    const p = await get('/api/companies/northwind/projects/willow-studio/overview');
    assert.equal(p.project.id, 'willow-studio');
    assert.ok(p.config.lanes.allowed.includes('fix'));
    assert.equal(p.features.length, 2);
    assert.deepEqual(p.can, { swap: true, edit: true, manage: true, manage_budget: true, sync: true });
    assert.ok(p.agents.find((a: Json) => a.role === 'backend-builder').spent_today_usd === 4.1);
    const planned = await get('/api/companies/northwind/projects/northwind-web/overview');
    assert.equal(planned.project.initialized, false);
    assert.deepEqual(planned.features, []);
    assert.equal((await send('GET', '/api/companies/northwind/projects/nope/overview')).status, 404);
    assert.equal((await send('GET', '/api/companies/nope/overview')).status, 404);
    for (const odd of ['/api/companies/..%2F..%2Fetc/overview', '/api/companies/%2e%2e/overview', '/api/projects/..%2Fx/overview', '/api/companies/northwind/projects/a%2Fb/overview']) {
      assert.ok([403, 404].includes((await send('GET', odd)).status), odd);
    }
  });

  it('approve and reject from the dashboard (also the decided state is visible)', async () => {
    const [a] = listApprovals(repo, { status: 'pending' });
    assert.ok(a);
    const res = await send('POST', `/api/approvals/${a.id}/decide`, { decision: 'reject', note: 'add acceptance criteria' });
    assert.equal(res.status, 200);
    const rows = (await get('/api/approvals')) as unknown as Json[];
    const row = rows.find((r) => r.id === a.id);
    assert.equal(row?.status, 'rejected');
    assert.equal(row?.source, 'dashboard');
    assert.equal(row?.org_name, 'Northwind');
    assert.equal(row?.feature_title, 'Contact form');
    assert.equal((await get('/api/home')).stats.waiting_on_you, 0);
  });

  it('budget: Unlimited by default; set and clear at organization and project level, including a project not cloned', async (t: TestContext) => {
    // A fixed day: near the end of a month the forecast stop falls in the next one, and stop_day is rightly null.
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 15, 12) });
    ledger(sb, SPENT);
    let b = await get('/api/budget/overview');
    assert.equal(b.totals.limits_set, 0);
    const k = b.organizations.find((o: Json) => o.id === 'northwind');
    assert.deepEqual(k.projects.map((p: Json) => p.id).sort(), ['northwind-web', 'willow-studio'], 'not-cloned projects are listed too');
    assert.ok(k.projects.find((p: Json) => p.id === 'willow-studio').agents.some((a: Json) => a.name === 'Ptah' && a.spent_month_usd === 4.1));

    assert.equal((await send('PUT', '/api/companies/northwind/budget', { mode: 'limited', monthly_usd: 200, daily_usd: 20 })).status, 200);
    assert.equal(loadCompany('northwind', sb.deirHome).budget.monthly_usd, 200);
    assert.equal((await send('PUT', '/api/companies/northwind/projects/willow-studio/budget', { mode: 'limited', monthly_usd: 6 })).status, 200);
    assert.equal((await send('PUT', '/api/companies/northwind/projects/northwind-web/budget', { mode: 'limited', monthly_usd: 30 })).status, 200);
    assert.equal((await send('PUT', '/api/companies/northwind/budget', { mode: 'limited' })).status, 400, 'a limit needs a monthly amount');
    b = await get('/api/budget/overview');
    assert.equal(b.totals.limits_set, 3);
    const vd = b.organizations.find((o: Json) => o.id === 'northwind').projects.find((p: Json) => p.id === 'willow-studio');
    assert.equal(vd.monthly_limit_usd, 6);
    assert.equal(vd.budget_source, 'registry');
    assert.equal(vd.stop_day, 17, '$5.30 by the 15th reaches $6 on the 17th');
    assert.equal(b.totals.nearest_stop.project, 'willow-studio');

    assert.equal((await send('PUT', '/api/companies/northwind/budget', { mode: 'unlimited' })).status, 200);
    assert.equal((await send('DELETE', '/api/companies/northwind/projects/northwind-web/budget')).status, 200);
    assert.equal((await send('PUT', '/api/companies/northwind/projects/willow-studio/budget', { mode: 'unlimited' })).status, 200);
    b = await get('/api/budget/overview');
    assert.equal(b.totals.limits_set, 0);
    assert.equal(loadCompany('northwind', sb.deirHome).budget.mode, 'unlimited');
  });

  it('skills: list capabilities with locks; swap and add create a pending skill approval, approved from the dashboard', async () => {
    let s = await get('/api/skills');
    const proj = () => s.projects.find((p: Json) => p.project === 'willow-studio');
    assert.ok(proj().capabilities.length > 0);
    assert.ok(proj().capabilities.every((c: Json) => Array.isArray(c.used_by) && Array.isArray(c.skills)));
    assert.equal(proj().can_swap, true);
    const swap = await send('POST', '/api/companies/northwind/projects/willow-studio/capabilities/docs/swap', { skill: 'our-docs', source: 'deir/skills', ref: 'v1.0.0' });
    assert.equal(swap.status, 200);
    const add = await send('POST', '/api/companies/northwind/projects/willow-studio/capabilities/docs/skills', { skill: 'extra-docs', source: 'other/skills', ref: 'v2' });
    assert.equal(add.status, 200);
    s = await get('/api/skills');
    const docs = proj().capabilities.find((c: Json) => c.id === 'docs');
    assert.deepEqual(docs.skills.map((m: Json) => m.skill), ['our-docs', 'extra-docs'], 'one capability, several skills');
    assert.equal(docs.review, 'pending-review');
    assert.equal(proj().pending.length, 1, 'core keeps one pending skill approval per capability');
    for (const a of proj().pending) assert.equal((await send('POST', `/api/approvals/${a.id}/decide`, { decision: 'approve' })).status, 200);
    assert.equal(readLock(repo).capabilities.docs?.review, 'approved');
    s = await get('/api/skills');
    assert.equal(proj().pending.length, 0);
    assert.equal((await send('POST', '/api/companies/northwind/projects/willow-studio/capabilities/docs/skills', { skill: 'no-source' })).status, 400);
  });

  it('settings list the runtimes (no agent on Codex by default) and skill sources; templates name the default', async () => {
    const st = await get('/api/settings');
    assert.equal(st.mode, 'local');
    assert.deepEqual(st.runtimes.map((r: Json) => r.id), ['claude-code', 'codex', 'generic']);
    assert.deepEqual(st.runtimes.find((r: Json) => r.id === 'codex').agents, [], 'no agent runs on Codex by default');
    assert.ok(st.runtimes.find((r: Json) => r.id === 'claude-code').agents.some((a: Json) => a.name === 'Maat'));
    assert.ok(st.sources.some((x: Json) => x.source === 'deir/skills'));
    const t = await get('/api/templates');
    assert.equal(t.default, 'software-company');
    assert.equal(t.templates[0].agents, 24);
  });

  it('creates an organization (Unlimited unless a limit is given), refuses duplicates and bad input; a standalone project gets its overview and budget', async () => {
    const res = await send('POST', '/api/companies', { id: 'sinai-soft', name: 'Sinai Soft', git_owner: 'sinai-team', git_owner_kind: 'org' });
    assert.equal(res.status, 201);
    const body = (await res.json()) as Json;
    assert.deepEqual(body.budget, { mode: 'unlimited' });
    assert.deepEqual(body.git_owner, { owner: 'sinai-team', kind: 'org' });
    assert.equal((await send('POST', '/api/companies', { id: 'sinai-soft', name: 'Again' })).status, 409);
    assert.equal((await send('POST', '/api/companies', { id: 'Bad Id', name: 'X' })).status, 400);
    assert.equal((await send('POST', '/api/companies', { id: 'ok-id', name: '' })).status, 400);
    assert.equal((await send('POST', '/api/companies', { id: 'ok-id', name: 'X', git_owner: 'not a name' })).status, 400);
    assert.equal((await send('POST', '/api/companies', { id: 'ok-id', name: 'X', template: 'nope' })).status, 400);
    const capped = await send('POST', '/api/companies', { id: 'capped', name: 'Capped', budget: { mode: 'limited', monthly_usd: 150, daily_usd: 10 } });
    assert.equal(capped.status, 201);
    assert.deepEqual(loadCompany('capped', sb.deirHome).budget, { mode: 'limited', monthly_usd: 150, daily_usd: 10 });
    const home = await get('/api/home');
    assert.ok(home.organizations.some((o: Json) => o.id === 'sinai-soft' && o.projects.length === 0));

    // A standalone project: its overview, its own budget, and its place on home.
    const dir = path.join(sb.dir, 'side');
    fs.mkdirSync(dir);
    writeFiles(dir, { 'package.json': '{"dependencies":{"next":"^15"}}' });
    assert.equal(deir(sb, ['init', '--project', 'side-tool', '--name', 'Side tool'], { cwd: dir }).status, 0);
    const p = await get('/api/projects/side-tool/overview');
    assert.equal(p.project.org, null);
    assert.equal(p.org_budget, null);
    assert.equal((await send('PUT', '/api/projects/side-tool/budget', { mode: 'limited', monthly_usd: 15 })).status, 200);
    const b = await get('/api/budget/overview');
    assert.equal(b.standalone.find((x: Json) => x.id === 'side-tool').monthly_limit_usd, 15);
    assert.ok((await get('/api/home')).standalone.some((x: Json) => x.id === 'side-tool'));
  });
});

describe('M2 routes: server mode roles', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const cookies: Record<string, string> = {};
  const as = (who: string, method: string, p: string, body?: unknown, extra: Record<string, string> = {}) =>
    app.request(`${base}${p}`, {
      method,
      headers: { cookie: cookies[who] ?? '', 'content-type': 'application/json', ...(method === 'GET' ? {} : { origin: base }), ...extra },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  before(() => {
    sb = sandbox();
    const repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'contact-form', '--title', 'Spec'], { cwd: repo });
    const owner = createUser({ name: 'Owner', email: 'owner@example.com', password: 'owner-password-1', workspaceOwner: true }, sb.deirHome);
    const admin = createUser({ name: 'Admin', email: 'admin@example.com', password: 'admin-password-1' }, sb.deirHome);
    const member = createUser({ name: 'Member', email: 'member@example.com', password: 'member-password-1' }, sb.deirHome);
    const viewer = createUser({ name: 'Viewer', email: 'viewer@example.com', password: 'viewer-password-1' }, sb.deirHome);
    const outsider = createUser({ name: 'Outsider', email: 'out@example.com', password: 'outsider-password-1' }, sb.deirHome);
    const guest = createUser({ name: 'Guest', email: 'guest@example.com', password: 'guest-password-1' }, sb.deirHome);
    setMember('northwind', admin.id, 'admin', sb.deirHome);
    setMember('northwind', member.id, 'member', sb.deirHome);
    setMember('northwind', viewer.id, 'viewer', sb.deirHome);
    setProjectMember('northwind', 'willow-studio', guest.id, 'viewer', sb.deirHome);
    for (const [k, u] of Object.entries({ owner, admin, member, viewer, outsider, guest })) cookies[k] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server' });
  });
  after(() => sb.cleanup());

  it('needs a session and the Origin on writes; only the workspace owner creates organizations', async () => {
    assert.equal((await app.request(`${base}/api/home`)).status, 401);
    assert.equal((await as('owner', 'POST', '/api/companies', { id: 'x1', name: 'X' }, { origin: 'http://evil.example' })).status, 403);
    assert.equal((await as('admin', 'POST', '/api/companies', { id: 'x2', name: 'X' })).status, 403);
    assert.equal((await as('owner', 'POST', '/api/companies', { id: 'x3', name: 'X' })).status, 201);
  });

  it('reads are filtered by role: an outsider sees nothing, a project guest sees only that project', async () => {
    const out = (await (await as('outsider', 'GET', '/api/home')).json()) as Json;
    assert.deepEqual(out.organizations, []);
    assert.equal(out.stats.waiting_on_you, 0);
    assert.equal(out.can_add_org, false);
    assert.equal((await as('outsider', 'GET', '/api/companies/northwind/overview')).status, 403);
    assert.equal((await as('outsider', 'GET', '/api/companies/northwind/projects/willow-studio/overview')).status, 403);
    assert.deepEqual(((await (await as('outsider', 'GET', '/api/skills')).json()) as Json).projects, []);
    assert.deepEqual(((await (await as('outsider', 'GET', '/api/activity')).json()) as Json).events, []);

    const guest = (await (await as('guest', 'GET', '/api/home')).json()) as Json;
    assert.deepEqual(guest.organizations, [], 'no org role');
    assert.deepEqual(guest.shared.map((p: Json) => p.id), ['willow-studio']);
    assert.equal(guest.needs_you.approvals[0].canDecide, false);
    const p = (await (await as('guest', 'GET', '/api/companies/northwind/projects/willow-studio/overview')).json()) as Json;
    assert.deepEqual(p.can, { swap: false, edit: false, manage: false, manage_budget: false, sync: false });
  });

  it('role checks on budgets, swaps and decisions', async () => {
    const cap = '/api/companies/northwind/projects/willow-studio/capabilities/docs/swap';
    assert.equal((await as('viewer', 'PUT', '/api/companies/northwind/budget', { mode: 'limited', monthly_usd: 10 })).status, 403);
    assert.equal((await as('admin', 'PUT', '/api/companies/northwind/budget', { mode: 'limited', monthly_usd: 10 })).status, 403, 'budgets are for owners');
    assert.equal((await as('admin', 'PUT', '/api/companies/northwind/projects/willow-studio/budget', { mode: 'limited', monthly_usd: 10 })).status, 403);
    assert.equal((await as('owner', 'PUT', '/api/companies/northwind/projects/willow-studio/budget', { mode: 'limited', monthly_usd: 10 })).status, 200);
    const b = (await (await as('admin', 'GET', '/api/budget/overview')).json()) as Json;
    const k = b.organizations.find((o: Json) => o.id === 'northwind');
    assert.equal(k.can_manage, false);
    assert.equal(k.projects[0].can_manage_budget, false);

    assert.equal((await as('member', 'POST', cap, { skill: 'our-docs' })).status, 403, 'members cannot swap');
    assert.equal((await as('admin', 'POST', cap, { skill: 'our-docs' })).status, 200);
    const pending = ((await (await as('member', 'GET', '/api/approvals?status=pending')).json()) as Json[]);
    assert.ok(pending.length >= 2 && pending.every((a) => a.canDecide === false));
    for (const a of pending) assert.equal((await as('member', 'POST', `/api/approvals/${a.id}/decide`, { decision: 'approve' })).status, 403);
    const skill = pending.find((a) => a.kind === 'skill');
    assert.ok(skill);
    assert.equal((await as('admin', 'POST', `/api/approvals/${skill.id}/decide`, { decision: 'approve' })).status, 200);
  });
});
