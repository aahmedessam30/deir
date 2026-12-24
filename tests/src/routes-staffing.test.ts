// The project's staff route, answered by Nest: switch a department on or off for this project, or staff one
// role. Both scopes (/api/companies/<org>/projects/<id> and /api/projects/<id>), the manage_org check, and the
// { error } answers for a bad body. And the organization's own staff route, for every project it has.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { addCustomAgent, createSession, createUser, loadContext, loadProject, setMember } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'staff-token-0123456789abcdef01';
const local = 'http://127.0.0.1';
const json = { 'x-deir-token': token, 'content-type': 'application/json', origin: local };

describe('the staff route is answered by Nest', () => {
  it('lists both scopes as moved', () => {
    assert.ok(isApiRoute('POST', '/api/companies/northwind/projects/willow-studio/staff'));
    assert.ok(isApiRoute('POST', '/api/projects/willow-studio/staff?org=northwind'));
  });
});

describe('POST .../staff in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  const changed: string[] = [];
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'repo', [], { staffed: true });
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', onProjectChanged: (r) => changed.push(r) });
  });
  after(() => sb.cleanup());

  it('staffs one role on the project and renders the agents again', async () => {
    const before = loadProject(root).agents ?? [];
    const role = 'mobile-builder';
    assert.ok(!before.includes(role), 'the stack-aware staff leaves the mobile builder off');
    const res = await app.request(`${local}/api/companies/northwind/projects/willow-studio/staff`, { method: 'POST', headers: json, body: JSON.stringify({ role, on: true }) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.ok((loadProject(root).agents ?? []).includes(role));
    assert.ok(changed.length >= 1);
  });

  it('switches a department through the standalone path (?org=), and back to the default with null', async () => {
    const url = `${local}/api/projects/willow-studio/staff?org=northwind`;
    assert.equal((await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ department: 'marketing', on: true }) })).status, 200);
    assert.equal(loadProject(root).departments?.marketing, true);
    assert.equal((await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ department: 'marketing', on: null }) })).status, 200);
    assert.equal(loadProject(root).departments?.marketing, undefined);
  });

  it('answers 400 with the reason for an unknown department, an empty body or taking the chief of staff off, and 404 for a project that does not exist', async () => {
    const url = `${local}/api/companies/northwind/projects/willow-studio/staff`;
    const bad = await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ department: 'nope', on: true }) });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: { code: 'bad_request', message: 'no department "nope"' } });
    const empty = await app.request(url, { method: 'POST', headers: json, body: '{}' });
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { error: { code: 'bad_request', message: 'department or role is required' } });
    const chief = await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ role: 'chief-of-staff', on: false }) });
    assert.equal(chief.status, 400);
    assert.match(((await chief.json()) as { error: { message: string } }).error.message, /chief of staff/);
    assert.ok((loadProject(root).agents ?? []).includes('chief-of-staff'), 'the chief of staff stays on the project');
    const noProject = await app.request(`${local}/api/companies/northwind/projects/nope/staff`, { method: 'POST', headers: json, body: JSON.stringify({ role: 'qa-tester', on: true }) });
    assert.equal(noProject.status, 404);
  });

  it('removes an agent from the project and adds it back; it stays in the roster, and the core agents (research, QA, docs) are marked', async () => {
    const url = `${local}/api/companies/northwind/projects/willow-studio/staff`;
    const role = 'devops';
    assert.ok((loadProject(root).agents ?? []).includes(role), 'the staffed project starts with devops on');
    assert.equal((await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ role, on: false }) })).status, 200);
    assert.ok(!(loadProject(root).agents ?? []).includes(role));
    const view = (await (await app.request(`${local}/api/companies/northwind/projects/willow-studio/overview`, { headers: json })).json()) as { agents: { role: string; enabled: boolean; unstaffed: boolean; core: boolean }[] };
    const off = view.agents.find((x) => x.role === role);
    assert.ok(off && !off.enabled && off.unstaffed && !off.core, 'still listed, off here, not a core agent');
    assert.deepEqual(view.agents.filter((x) => x.core).map((x) => x.role).sort(), ['qa-tester', 'researcher', 'tech-writer'], 'the core agents the dashboard disables and restores');
    assert.equal((await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ role, on: true }) })).status, 200);
    assert.ok((loadProject(root).agents ?? []).includes(role));
  });
});

describe('POST /api/companies/<org>/staff', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  const changed: string[] = [];
  const url = `${local}/api/companies/northwind/staff`;
  const post = (to: string, body: unknown) => app.request(to, { method: 'POST', headers: json, body: JSON.stringify(body) });
  const on = () => loadContext(root, sb.deirHome).company.departments.flatMap((d) => d.agents).filter((a) => a.enabled).map((a) => a.role);
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'repo', [], { staffed: true });
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', onProjectChanged: (r) => changed.push(r) });
  });
  after(() => sb.cleanup());

  it('makes a department that is off available, so a project can add one of its agents', async () => {
    const project = `${local}/api/companies/northwind/projects/willow-studio/staff`;
    const early = await post(url, { role: 'finance', on: false });
    assert.deepEqual(await early.json(), { ok: true, changed: [] });
    assert.deepEqual(await (await post(url, { department: 'operations', on: true })).json(), { ok: true, changed: ['finance', 'recruiter'] });
    assert.ok(!on().includes('finance'), 'available, not in the project yet');
    assert.equal((await post(project, { role: 'finance', on: true })).status, 200);
    assert.ok(on().includes('finance') && !on().includes('recruiter'));
    const view = (await (await app.request(`${local}/api/companies/northwind/overview`, { headers: json })).json()) as { departments: { agents: { role: string; projects: number }[] }[] };
    const count = (role: string) => view.departments.flatMap((d) => d.agents).find((a) => a.role === role)?.projects;
    assert.deepEqual([count('finance'), count('recruiter')], [1, 0]);
  });

  it('an agent off in the organization is off in a project that switched its department on, and comes back with the project\'s own choice', async () => {
    const project = `${local}/api/companies/northwind/projects/willow-studio/staff`;
    for (const role of ['content-writer', 'seo-specialist']) assert.equal((await post(project, { role, on: true })).status, 200);
    changed.length = 0;
    assert.equal((await post(url, { role: 'content-writer', on: false })).status, 200);
    assert.deepEqual(changed.map((r) => fs.realpathSync(r)), [fs.realpathSync(root)], 'its projects are rendered again');
    assert.ok(!on().includes('content-writer') && on().includes('seo-specialist'));
    const refused = await post(project, { role: 'content-writer', on: true });
    assert.equal(refused.status, 400);
    assert.match(((await refused.json()) as { error: { message: string } }).error.message, /organization page/);
    assert.equal((await post(url, { role: 'content-writer', on: true })).status, 200);
    assert.deepEqual(on().filter((r) => ['content-writer', 'seo-specialist', 'marketer'].includes(r)), ['content-writer', 'seo-specialist']);
  });

  it('switches a custom agent in its own file and leaves the rest of the file alone', async () => {
    const text = '---\nrole: data-analyst\nname: Willow\ndescription: "Reads data."   # one line\ndepartment: product\n---\nYou are {{name}}.\n\nenabled: this line is text\n';
    addCustomAgent('northwind', text, sb.deirHome);
    const file = path.join(sb.deirHome, 'companies', 'northwind', 'agents', 'data-analyst.md');
    assert.equal((await post(url, { role: 'data-analyst', on: false })).status, 200);
    assert.equal(fs.readFileSync(file, 'utf8'), text.replace('product\n---', 'product\nenabled: false\n---'));
    assert.equal((await post(url, { role: 'data-analyst', on: true })).status, 200);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  });

  it('answers 400 for a bad body or the chief of staff, and 404 for an unknown organization', async () => {
    for (const body of [{}, { role: 'finance' }, { role: 'nope', on: true }, { department: 'nope', on: true }, { role: 'chief-of-staff', on: false }]) {
      assert.equal((await post(url, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await post(`${local}/api/companies/nope/staff`, { role: 'finance', on: true })).status, 404);
    await post(url, { department: 'leadership', on: false });
    assert.ok(on().includes('chief-of-staff'));
  });
});

describe('POST .../staff in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let owner: string;
  let member: string;
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    initProject(sb, 'repo', [], { staffed: true });
    const o = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1', workspaceOwner: true }, sb.deirHome);
    const m = createUser({ name: 'Willow Lee', email: 'willow@example.com', password: 'a-long-password-2' }, sb.deirHome);
    setMember('northwind', o.id, 'owner', sb.deirHome);
    setMember('northwind', m.id, 'member', sb.deirHome);
    owner = `deir_session=${createSession(o.id, sb.deirHome).token}`;
    member = `deir_session=${createSession(m.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('needs a session, then manage_org: a member is refused, the owner is not', async () => {
    const url = `${base}/api/companies/northwind/projects/willow-studio/staff`;
    const body = JSON.stringify({ role: 'mobile-builder', on: true });
    const headers = { 'content-type': 'application/json', origin: base };
    assert.equal((await app.request(url, { method: 'POST', headers, body })).status, 401);
    assert.equal((await app.request(url, { method: 'POST', headers: { ...headers, cookie: member }, body })).status, 403);
    assert.equal((await app.request(url, { method: 'POST', headers: { ...headers, cookie: owner }, body })).status, 200);
  });
});
