// The project page's Skills card: the read route (per enabled agent, at most three skills loaded from the
// start, installed or not; the optional capabilities with their defaults) and the optional switch (owner or
// admin only; the phone is refused on the share listener, see share.test.ts). Both scopes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, installPlan, installSkills, loadContext, loadProject, setMember, type Fetcher } from '@deir/core';
import { isApiRoute, PHONE_ROUTES } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const token = 'skills-card-token-0123456789abcd';
const local = 'http://127.0.0.1';
const json = { 'x-deir-token': token, 'content-type': 'application/json', origin: local };

interface Card {
  installed_count: number;
  last_installed_at: string | null;
  max_per_agent: number;
  can_switch: boolean;
  agents: { role: string; name: string; department: string; skills: { name: string; capability: string; source: string | null; ref: string | null; installed: boolean }[] }[];
  optional: { id: string; on: boolean; on_by_default: boolean; skills: string[]; used_by: { role: string }[] }[];
}

/** A fake git fetch that has only the Ponytail skills: every other source finds nothing. */
const ponytailOnly: Fetcher = (repoUrl, _ref, dest) => {
  fs.mkdirSync(dest, { recursive: true });
  if (repoUrl.includes('DietrichGebert/ponytail')) {
    writeFiles(dest, {
      'skills/ponytail/SKILL.md': '---\nname: ponytail\ndescription: lean\n---\nKeep it small.\n',
      'skills/ponytail-review/SKILL.md': '---\nname: ponytail-review\ndescription: lean review\n---\nCut what is not needed.\n',
    });
  }
  return 'c0ffee0000000000000000000000000000000003';
};

describe('the Skills card routes', () => {
  it('lists the read route for the phone and keeps the switch off it', () => {
    assert.ok(isApiRoute('GET', '/api/companies/northwind/projects/willow-studio/skills'));
    assert.ok(isApiRoute('POST', '/api/projects/willow-studio/optional-skills/lean-build?org=northwind'));
    assert.ok(PHONE_ROUTES.includes('GET /api/projects/:project/skills'));
    assert.ok(!PHONE_ROUTES.some((r) => r.includes('optional-skills')));
  });
});

describe('GET .../skills and POST .../optional-skills/:cap in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  const changed: string[] = [];
  const card = async (url = `${local}/api/companies/northwind/projects/willow-studio/skills`) => {
    const res = await app.request(url, { headers: json });
    assert.equal(res.status, 200);
    return (await res.json()) as Card;
  };
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'repo', [], { staffed: true });
    const ctx = loadContext(root, sb.deirHome);
    const only = installPlan(ctx.project, ctx.company, ctx.home).filter((i) => i.names.some((n) => n.startsWith('ponytail'))).map((i) => i.id);
    installSkills(ctx.project, ctx.company, ctx.home, { fetch: ponytailOnly, only });
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', onProjectChanged: (r) => changed.push(r) });
  });
  after(() => sb.cleanup());

  it('shows each enabled agent with at most three skills, installed or loading after install, with Ponytail on by default and caveman off', async () => {
    const c = await card();
    const ctx = loadContext(root, sb.deirHome);
    const enabled = ctx.company.departments.flatMap((d) => d.agents).filter((a) => a.enabled).map((a) => a.role).sort();
    assert.deepEqual(c.agents.map((a) => a.role).sort(), enabled, 'only the agents staffed and on here');
    assert.ok(!c.agents.some((a) => a.role === 'mobile-builder'), 'the stack-aware staff leaves the mobile builder off');
    assert.equal(c.max_per_agent, 3);
    for (const a of c.agents) assert.ok(a.skills.length <= 3, `${a.role}: ${a.skills.length}`);
    const lean = c.agents.flatMap((a) => a.skills).filter((s) => s.name === 'ponytail' || s.name === 'ponytail-review');
    assert.ok(lean.length, 'Ponytail is loaded by default');
    assert.ok(lean.every((s) => s.installed && s.source === 'DietrichGebert/ponytail' && s.ref === 'c0ffee0'), JSON.stringify(lean));
    const notYet = c.agents.flatMap((a) => a.skills).filter((s) => !s.installed);
    assert.ok(notYet.length, 'catalog skills not fetched yet load after install');
    assert.equal(c.installed_count, 2);
    assert.ok(c.last_installed_at);
    assert.equal(c.can_switch, true);

    const opt = Object.fromEntries(c.optional.map((o) => [o.id, o]));
    assert.deepEqual([opt['lean-build']?.on, opt['lean-build']?.on_by_default], [true, true]);
    assert.deepEqual([opt['lean-review']?.on, opt['lean-review']?.on_by_default], [true, true]);
    assert.deepEqual([opt['terse-output']?.on, opt['terse-output']?.on_by_default], [false, false]);
    assert.deepEqual(opt['terse-output']?.skills, ['caveman']);
    assert.ok(opt['lean-review']?.used_by.some((a) => a.role === 'code-reviewer'));
  });

  it('switches an optional skill off and keeps it off, and one on, through both scopes; 400 for a capability that is not optional or a missing on', async () => {
    const off = await app.request(`${local}/api/companies/northwind/projects/willow-studio/optional-skills/lean-build`, { method: 'POST', headers: json, body: JSON.stringify({ on: false }) });
    assert.equal(off.status, 200);
    assert.deepEqual(await off.json(), { ok: true, capability: 'lean-build', on: false });
    assert.deepEqual(loadProject(root).optional_capabilities_off, ['lean-build']);
    assert.ok(changed.length >= 1, 'the agents are rendered again');
    const on = await app.request(`${local}/api/projects/willow-studio/optional-skills/terse-output?org=northwind`, { method: 'POST', headers: json, body: JSON.stringify({ on: true }) });
    assert.equal(on.status, 200);
    assert.deepEqual(loadProject(root).optional_capabilities, ['terse-output']);
    const opt = Object.fromEntries((await card(`${local}/api/projects/willow-studio/skills?org=northwind`)).optional.map((o) => [o.id, o.on]));
    assert.deepEqual(opt, { 'lean-build': false, 'lean-review': true, 'terse-output': true });
    const c = await card();
    assert.ok(!c.agents.flatMap((a) => a.skills).some((s) => s.name === 'ponytail'), 'lean-build off: not loaded');

    const url = `${local}/api/companies/northwind/projects/willow-studio/optional-skills`;
    const notOptional = await app.request(`${url}/code-review`, { method: 'POST', headers: json, body: JSON.stringify({ on: true }) });
    assert.equal(notOptional.status, 400);
    assert.equal((await app.request(`${url}/lean-build`, { method: 'POST', headers: json, body: '{}' })).status, 400);
  });
});

describe('the Skills card in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const cookies: Record<string, string> = {};
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    initProject(sb, 'repo', [], { staffed: true });
    const people = [
      ['owner', 'Sam Carter', 'sam@example.com', true],
      ['admin', 'Ari Lane', 'ari@example.com', false],
      ['member', 'Willow Lee', 'willow@example.com', false],
      ['viewer', 'Noor Hale', 'noor@example.com', false],
    ] as const;
    for (const [role, name, email, workspaceOwner] of people) {
      const u = createUser({ name, email, password: `a-long-password-${role}`, workspaceOwner }, sb.deirHome);
      setMember('northwind', u.id, role, sb.deirHome);
      cookies[role] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
    }
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('lets everyone who reads the project see the card; only the owner and admins may switch', async () => {
    const read = `${base}/api/companies/northwind/projects/willow-studio/skills`;
    assert.equal((await app.request(read)).status, 401);
    for (const role of ['member', 'viewer']) {
      const res = await app.request(read, { headers: { cookie: cookies[role]! } });
      assert.equal(res.status, 200, role);
      assert.equal(((await res.json()) as Card).can_switch, false, role);
    }
    const url = `${base}/api/companies/northwind/projects/willow-studio/optional-skills/lean-review`;
    const headers = { 'content-type': 'application/json', origin: base };
    const body = JSON.stringify({ on: false });
    for (const role of ['member', 'viewer']) assert.equal((await app.request(url, { method: 'POST', headers: { ...headers, cookie: cookies[role]! }, body })).status, 403, role);
    for (const role of ['admin', 'owner']) assert.equal((await app.request(url, { method: 'POST', headers: { ...headers, cookie: cookies[role]! }, body })).status, 200, role);
  });
});
