// Organizations, projects and the add-project helpers, answered by Nest. The answers the
// dashboard relies on: 201 for what is created, 409 for a taken id, the { error } answers (stacks/detect also
// sends the path check), and who may add what.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, setMember } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { gitRepo, initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e2a-token-0123456789abcdef0123';
const local = 'http://127.0.0.1';
const read = { 'x-deir-token': token };
const write = { ...read, 'content-type': 'application/json', origin: local };

describe('E2a routes are answered by Nest', () => {
  it('lists them as moved', () => {
    for (const [m, p] of [
      ['GET', '/api/stacks'], ['GET', '/api/projects'], ['POST', '/api/projects'], ['GET', '/api/workspace'], ['GET', '/api/companies'],
      ['GET', '/api/companies/northwind'], ['POST', '/api/companies'], ['GET', '/api/project-setup/options'], ['POST', '/api/projects/validate-path'],
      ['GET', '/api/stacks/detect'], ['GET', '/api/project-setup/staff'], ['GET', '/api/project-setup/id-taken'],
    ] as const) assert.ok(isApiRoute(m, p), `${m} ${p}`);
  });
});

describe('organizations and projects in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('lists the organizations, one organization, and 404 for an unknown one', async () => {
    const list = (await (await app.request(`${local}/api/companies`, { headers: read })).json()) as { id: string; role: string }[];
    assert.deepEqual(list.map((c) => c.id), ['northwind']);
    const one = await app.request(`${local}/api/companies/northwind`, { headers: read });
    assert.equal(one.status, 200);
    const body = (await one.json()) as { id: string; departments: { id: string }[]; budget: { summary: string } };
    assert.equal(body.id, 'northwind');
    assert.ok(body.departments.some((d) => d.id === 'engineering'));
    assert.equal(typeof body.budget.summary, 'string');
    const none = await app.request(`${local}/api/companies/nope`, { headers: read });
    assert.equal(none.status, 404);
    assert.deepEqual(await none.json(), { error: { code: 'not_found', message: 'no company nope' } });
  });

  it('creates an organization with 201, and 409 when the id is taken', async () => {
    const body = JSON.stringify({ id: 'willow-labs', name: 'Willow Labs' });
    const made = await app.request(`${local}/api/companies`, { method: 'POST', headers: write, body });
    assert.equal(made.status, 201);
    assert.equal(((await made.json()) as { id: string }).id, 'willow-labs');
    assert.equal((await app.request(`${local}/api/companies`, { method: 'POST', headers: write, body })).status, 409);
  });

  it('registers a project with 201; a relative path is 400 and a taken id 409', async () => {
    const body = JSON.stringify({ org: 'northwind', id: 'northwind-docs', name: 'Northwind Docs', path: path.join(sb.dir, 'docs') });
    const made = await app.request(`${local}/api/projects`, { method: 'POST', headers: write, body });
    assert.equal(made.status, 201);
    const row = ((await made.json()) as { project: { id: string; org: string; role: string } }).project;
    assert.equal(row.id, 'northwind-docs');
    assert.equal(row.org, 'northwind');
    assert.equal((await app.request(`${local}/api/projects`, { method: 'POST', headers: write, body })).status, 409);
    const rel = await app.request(`${local}/api/projects`, { method: 'POST', headers: write, body: JSON.stringify({ org: 'northwind', id: 'x', name: 'X', path: 'code/x' }) });
    assert.equal(rel.status, 400);
    const listed = (await (await app.request(`${local}/api/projects?org=northwind`, { headers: read })).json()) as { projects: { id: string }[] };
    assert.ok(listed.projects.some((p) => p.id === 'northwind-docs'));
  });

  it('sums up the workspace', async () => {
    const w = (await (await app.request(`${local}/api/workspace`, { headers: read })).json()) as { mode: string; projects: { total: number }; approvals: { pending: number } };
    assert.equal(w.mode, 'local');
    assert.ok(w.projects.total >= 1);
    assert.equal(typeof w.approvals.pending, 'number');
  });

  it('searches the stack catalog; an unknown layer is 400', async () => {
    const found = (await (await app.request(`${local}/api/stacks?q=laravel`, { headers: read })).json()) as { results: { id: string }[] };
    assert.ok(found.results.some((s) => s.id === 'laravel'));
    assert.equal((await app.request(`${local}/api/stacks?layer=nope`, { headers: read })).status, 400);
  });

  it('detects a stack; a missing folder is 404 with the path check next to the error', async () => {
    const ok = await app.request(`${local}/api/stacks/detect?path=${encodeURIComponent(gitRepo(sb, 'detect-me'))}`, { headers: read });
    assert.equal(ok.status, 200);
    assert.ok(((await ok.json()) as { detected: unknown[] }).detected.length > 0);
    const missing = await app.request(`${local}/api/stacks/detect?path=${encodeURIComponent(path.join(sb.dir, 'not-here'))}`, { headers: read });
    assert.equal(missing.status, 404);
    const body = (await missing.json()) as { error: { code: string; message: string; details: { check: { exists: boolean } } } };
    assert.equal(body.error.code, 'not_found');
    assert.match(body.error.message, /^no folder at /);
    assert.equal(body.error.details.check.exists, false);
  });

  it('checks a path, suggests staff and tells whether an id is taken', async () => {
    const v = await app.request(`${local}/api/projects/validate-path`, { method: 'POST', headers: write, body: JSON.stringify({ path: repo }) });
    assert.equal(v.status, 200);
    assert.ok(((await v.json()) as { registered: { id: string }[] }).registered.some((p) => p.id === 'willow-studio'));
    // The same folder through a link (on macOS os.tmpdir() is /var/..., which links to /private/var/...).
    const link = path.join(sb.dir, 'repo-link');
    fs.symlinkSync(repo, link, 'junction');
    const viaLink = await app.request(`${local}/api/projects/validate-path`, { method: 'POST', headers: write, body: JSON.stringify({ path: link }) });
    assert.ok(((await viaLink.json()) as { registered: { id: string }[] }).registered.some((p) => p.id === 'willow-studio'), 'a link to a registered folder is found');
    const staff = (await (await app.request(`${local}/api/project-setup/staff?org=northwind&stack=${encodeURIComponent('{"backend":["laravel"]}')}`, { headers: read })).json()) as { suggested: number; total: number };
    assert.ok(staff.suggested > 0 && staff.total >= staff.suggested);
    assert.equal((await app.request(`${local}/api/project-setup/staff?stack=not-json`, { headers: read })).status, 400);
    const taken = (await (await app.request(`${local}/api/project-setup/id-taken?id=willow-studio`, { headers: read })).json()) as { taken: boolean; scopes: string[] };
    assert.deepEqual(taken, { id: 'willow-studio', taken: true, scopes: ['northwind'] });
    const opts = (await (await app.request(`${local}/api/project-setup/options`, { headers: read })).json()) as { can_standalone: boolean };
    assert.equal(opts.can_standalone, true);
  });
});

describe('organizations and projects in server mode', () => {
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

  it('a member reads the organization but cannot create organizations or add projects', async () => {
    const headers = { cookie: member };
    assert.equal((await app.request(`${base}/api/companies/northwind`, { headers })).status, 200);
    const w = { ...headers, 'content-type': 'application/json', origin: base };
    const org = await app.request(`${base}/api/companies`, { method: 'POST', headers: w, body: JSON.stringify({ id: 'x', name: 'X' }) });
    assert.equal(org.status, 403);
    assert.deepEqual(await org.json(), { error: { code: 'forbidden', message: 'not allowed: only the workspace owner creates organizations' } });
    const options = await app.request(`${base}/api/project-setup/options`, { headers });
    assert.equal(options.status, 403);
    assert.deepEqual(await options.json(), { error: { code: 'forbidden', message: 'not allowed: you cannot add projects' } });
    assert.equal((await app.request(`${base}/api/projects`, { method: 'POST', headers: w, body: JSON.stringify({ org: 'northwind', id: 'y', name: 'Y' }) })).status, 403);
  });
});
