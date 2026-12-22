// Skills and capabilities, answered by Nest. The registry, discovery (sources, proposals), and a
// project's capabilities, swaps and added skills for both scopes: a swap or an added skill waits for a
// "skill" approval; bad bodies are 400; only the workspace owner manages sources and proposals.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, listApprovals, setMember } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e5-token-0123456789abcdef01234';
const local = 'http://127.0.0.1';
const read = { 'x-deir-token': token };
const write = { ...read, 'content-type': 'application/json', origin: local };

describe('E5 routes are answered by Nest', () => {
  it('lists them as moved', () => {
    for (const [m, p] of [
      ['GET', '/api/skills'],
      ['GET', '/api/skills/discovery'],
      ['POST', '/api/skills/discover'],
      ['POST', '/api/skills/proposals/p-1/accept'],
      ['POST', '/api/skills/proposals/p-1/reject'],
      ['POST', '/api/skills/sources'],
      ['DELETE', '/api/skills/sources?url=x'],
      ['GET', '/api/companies/northwind/projects/willow-studio/capabilities'],
      ['GET', '/api/projects/willow-studio/capabilities'],
      ['POST', '/api/companies/northwind/projects/willow-studio/capabilities/docs/swap'],
      ['POST', '/api/projects/willow-studio/capabilities/docs/swap'],
      ['POST', '/api/companies/northwind/projects/willow-studio/capabilities/docs/skills'],
      ['POST', '/api/projects/willow-studio/capabilities/docs/skills'],
    ] as const) assert.ok(isApiRoute(m, p), `${m} ${p}`);
  });
});

describe('skills in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('the registry lists the project with its capabilities', async () => {
    const r = (await (await app.request(`${local}/api/skills`, { headers: read })).json()) as { projects: { project: string; can_swap: boolean; capabilities: { id: string }[] }[] };
    assert.equal(r.projects[0]?.project, 'willow-studio');
    assert.equal(r.projects[0]?.can_swap, true);
    assert.ok(r.projects[0]?.capabilities.some((c) => c.id === 'docs'));
  });

  it("a project's capabilities, the same through both scopes", async () => {
    const a = await (await app.request(`${local}/api/companies/northwind/projects/willow-studio/capabilities`, { headers: read })).json();
    const b = await (await app.request(`${local}/api/projects/willow-studio/capabilities?org=northwind`, { headers: read })).json();
    assert.deepEqual(a, b);
    assert.ok(Array.isArray((a as { resolved: unknown[] }).resolved));
  });

  it('a swap and an added skill wait for a skill approval; bad bodies are 400', async () => {
    const swap = await app.request(`${local}/api/companies/northwind/projects/willow-studio/capabilities/docs/swap`, { method: 'POST', headers: write, body: JSON.stringify({ skill: 'our-docs' }) });
    assert.equal(swap.status, 200);
    const noSkill = await app.request(`${local}/api/projects/willow-studio/capabilities/docs/swap?org=northwind`, { method: 'POST', headers: write, body: '{}' });
    assert.equal(noSkill.status, 400);
    assert.deepEqual(await noSkill.json(), { error: { code: 'bad_request', message: 'skill (or skills: [...]) is required' } });
    const add = await app.request(`${local}/api/projects/willow-studio/capabilities/docs/skills?org=northwind`, { method: 'POST', headers: write, body: JSON.stringify({ skill: 'docs-writer', source: 'https://github.com/example/skills', ref: 'v1' }) });
    assert.equal(add.status, 200);
    const noSource = await app.request(`${local}/api/companies/northwind/projects/willow-studio/capabilities/docs/skills`, { method: 'POST', headers: write, body: JSON.stringify({ skill: 'x' }) });
    assert.equal(noSource.status, 400);
    assert.deepEqual(await noSource.json(), { error: { code: 'bad_request', message: 'skill and source are required (ref is recommended)' } });
    const pending = listApprovals(root, { status: 'pending' }).filter((a) => a.kind === 'skill');
    assert.ok(pending.length >= 1, 'a skill approval waits');
  });

  it('sources: allow an https source, refuse another kind, remove it', async () => {
    const url = 'https://github.com/example/skills';
    const ok = await app.request(`${local}/api/skills/sources`, { method: 'POST', headers: write, body: JSON.stringify({ url, note: 'ours' }) });
    assert.equal(ok.status, 200);
    const bad = await app.request(`${local}/api/skills/sources`, { method: 'POST', headers: write, body: JSON.stringify({ url: 'http://example.com' }) });
    assert.equal(bad.status, 400);
    const d = (await (await app.request(`${local}/api/skills/discovery`, { headers: read })).json()) as { sources: { url: string }[]; can_manage_sources: boolean };
    assert.ok(d.sources.some((s) => s.url === url));
    assert.equal(d.can_manage_sources, true);
    const gone = await app.request(`${local}/api/skills/sources?url=${encodeURIComponent(url)}`, { method: 'DELETE', headers: write });
    assert.equal(gone.status, 200);
    assert.equal(((await gone.json()) as { removed: boolean }).removed, true);
  });

  it('discovery needs a project; an unknown proposal is 404 to reject and 400 to accept', async () => {
    const none = await app.request(`${local}/api/skills/discover`, { method: 'POST', headers: write, body: '{}' });
    assert.equal(none.status, 400);
    assert.deepEqual(await none.json(), { error: { code: 'bad_request', message: 'project is required' } });
    assert.equal((await app.request(`${local}/api/skills/proposals/nope/reject`, { method: 'POST', headers: write })).status, 404);
    const accept = await app.request(`${local}/api/skills/proposals/nope/accept`, { method: 'POST', headers: write, body: JSON.stringify({ org: 'northwind', project: 'willow-studio', capability: 'docs', skill: 'x' }) });
    assert.equal(accept.status, 400);
  });
});

describe('skills in server mode', () => {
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

  it('a member reads the registry but cannot manage sources, proposals or swaps', async () => {
    assert.equal((await app.request(`${base}/api/skills`, { headers: { cookie: member } })).status, 200);
    const w = { cookie: member, 'content-type': 'application/json', origin: base };
    const src = await app.request(`${base}/api/skills/sources`, { method: 'POST', headers: w, body: JSON.stringify({ url: 'https://github.com/example/skills' }) });
    assert.equal(src.status, 403);
    assert.deepEqual(await src.json(), { error: { code: 'forbidden', message: 'not allowed: only the workspace owner allows skill sources' } });
    assert.equal((await app.request(`${base}/api/skills/sources?url=x`, { method: 'DELETE', headers: w })).status, 403);
    assert.equal((await app.request(`${base}/api/skills/proposals/p/reject`, { method: 'POST', headers: w })).status, 403);
    assert.equal((await app.request(`${base}/api/skills/discover`, { method: 'POST', headers: w, body: JSON.stringify({ org: 'northwind', project: 'willow-studio' }) })).status, 403);
  });
});
