// The project's staff route, answered by Nest: switch a department on or off for this project, or staff one
// role. Both scopes (/api/companies/<org>/projects/<id> and /api/projects/<id>), the manage_org check, and the
// { error } answers for a bad body.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, loadProject, setMember } from '@deir/core';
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

  it('answers 400 with the reason for an unknown department or an empty body', async () => {
    const url = `${local}/api/companies/northwind/projects/willow-studio/staff`;
    const bad = await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ department: 'nope', on: true }) });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: { code: 'bad_request', message: 'no department "nope"' } });
    const empty = await app.request(url, { method: 'POST', headers: json, body: '{}' });
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { error: { code: 'bad_request', message: 'department or role is required' } });
  });

  it('removes an agent from the project and adds it back; it stays in the roster', async () => {
    const url = `${local}/api/companies/northwind/projects/willow-studio/staff`;
    const role = 'devops';
    assert.ok((loadProject(root).agents ?? []).includes(role), 'the staffed project starts with devops on');
    assert.equal((await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ role, on: false }) })).status, 200);
    assert.ok(!(loadProject(root).agents ?? []).includes(role));
    const view = (await (await app.request(`${local}/api/companies/northwind/projects/willow-studio/overview`, { headers: json })).json()) as { agents: { role: string; enabled: boolean; unstaffed: boolean; core: boolean }[] };
    const off = view.agents.find((x) => x.role === role);
    assert.ok(off && !off.enabled && off.unstaffed && !off.core, 'still listed, off here, not a core agent');
    assert.equal((await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ role, on: true }) })).status, 200);
    assert.ok((loadProject(root).agents ?? []).includes(role));
  });

  it('marks the core agents (research, QA, docs) so the dashboard disables and restores them', async () => {
    const view = (await (await app.request(`${local}/api/companies/northwind/projects/willow-studio/overview`, { headers: json })).json()) as { agents: { role: string; core: boolean }[] };
    const core = view.agents.filter((x) => x.core).map((x) => x.role).sort();
    assert.deepEqual(core, ['qa-tester', 'researcher', 'tech-writer']);
  });

  it('refuses to take the chief of staff off a project', async () => {
    const res = await app.request(`${local}/api/companies/northwind/projects/willow-studio/staff`, { method: 'POST', headers: json, body: JSON.stringify({ role: 'chief-of-staff', on: false }) });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: { message: string } }).error.message, /chief of staff/);
    assert.ok((loadProject(root).agents ?? []).includes('chief-of-staff'));
  });

  it('answers 404 for a project that does not exist', async () => {
    const res = await app.request(`${local}/api/companies/northwind/projects/nope/staff`, { method: 'POST', headers: json, body: JSON.stringify({ role: 'qa-tester', on: true }) });
    assert.equal(res.status, 404);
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
