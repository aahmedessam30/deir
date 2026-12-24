// "Don't sync this project" on a laptop: the project page's route (local mode, owners and admins, Origin
// checked on cookie writes), its effect on the outbox (held while off, sent once when on again), and
// "deir project sync" (show for anyone, on|off for a human at a terminal only; the guard's block is in guard.test).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eventStore, homeDb, nextBatch, outboxStatus, ProjectMatcher, syncSkipped, writeSetting, type SyncProject } from '@deir/core';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

const NW: SyncProject = { org: 'northwind', id: 'willow-studio' };
const TOKEN = 'project-sync-token-0123456789';
const BASE = 'http://127.0.0.1';
const P = '/api/companies/northwind/projects/willow-studio';

describe('a project set not to sync, on the laptop', () => {
  let sb: Sandbox;
  let repo = '';
  let app: OfficeTestApp;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    app = officeApp({ home: sb.deirHome, token: TOKEN });
  });
  after(() => sb.cleanup());

  const post = (url: string, body: unknown, headers: Record<string, string> = { 'x-deir-token': TOKEN }) =>
    app.request(`${BASE}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('a write by cookie must come from the office itself', async () => {
    const cookie = `deir_local=${TOKEN}`;
    for (const headers of [{ cookie }, { cookie, origin: 'https://evil.example.com' }] as Record<string, string>[]) {
      const res = await post(`${P}/sync`, { on: false }, headers);
      assert.equal(res.status, 403);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'cross_site_refused');
    }
    assert.equal((await post(`${P}/sync`, { on: false }, { cookie, origin: BASE })).status, 200);
    assert.equal((await post(`${P}/sync`, { on: true }, { cookie, origin: BASE })).status, 200);
    assert.equal(syncSkipped(sb.deirHome).size, 0);
  });

  it('needs on as true or false, and a known project', async () => {
    assert.equal((await post(`${P}/sync`, { on: 'no' })).status, 400);
    assert.equal((await post(`${P}/sync`, {})).status, 400);
    assert.deepEqual(await (await post(`${P}/sync`, { share_text: true })).json(), { linked: false, on: true, share_text: true }, 'the text of criteria and plans: off until turned on');
    assert.deepEqual(await (await post(`${P}/sync`, { share_text: false })).json(), { linked: false, on: true, share_text: false });
    assert.equal((await post('/api/companies/northwind/projects/no-such/sync', { on: false })).status, 404);
    assert.equal((await post('/api/projects/no-such/sync', { on: false })).status, 404);
  });

  it('the project page shows it on until turned off; off holds what comes next; on again puts it back in line, each row once', async () => {
    const res = await app.request(`${BASE}${P}/overview`, { headers: { 'x-deir-token': TOKEN } });
    const body = (await res.json()) as { sync: { linked: boolean; on: boolean }; can: { sync: boolean } };
    assert.deepEqual(body.sync, { linked: false, on: true, share_text: false });
    assert.equal(body.can.sync, true);
    const off = await post(`${P}/sync`, { on: false });
    assert.deepEqual(await off.json(), { linked: false, on: false, share_text: false });
    assert.ok(syncSkipped(sb.deirHome).has('northwind/willow-studio'));
    // The outbox fills only on a linked laptop: a stand-in link row for the append, gone again after.
    writeSetting(sb.deirHome, 'sync:link', {});
    eventStore(repo, sb.deirHome).append({ type: 'gate.result', actor: 'qa', data: { gate: 'dod', ok: true, missing: [] } });
    homeDb(sb.deirHome).run("DELETE FROM settings WHERE key = 'sync:link'");
    assert.deepEqual(nextBatch(sb.deirHome, 'dev-1', new ProjectMatcher([NW], sb.deirHome)).items, []);
    const held = outboxStatus(sb.deirHome).held;
    assert.ok(held > 0);
    const on = await post(`${P}/sync`, { on: true });
    assert.deepEqual(await on.json(), { linked: false, on: true, share_text: false });
    assert.equal(outboxStatus(sb.deirHome).held, 0);
    const batch = nextBatch(sb.deirHome, 'dev-1', new ProjectMatcher([NW], sb.deirHome));
    assert.equal(batch.items.length, held);
    assert.equal(new Set(batch.items.map((i) => i.key)).size, batch.items.length);
    homeDb(sb.deirHome).run("UPDATE sync_outbox SET status = 'sent' WHERE status = 'pending'");
    await post(`${P}/sync`, { on: false });
    await post(`${P}/sync`, { on: true });
    assert.equal(outboxStatus(sb.deirHome).pending, 0, 'sent rows are not sent again');
  });

  it('deir project sync: shows for anyone, changes for a human at a terminal only', () => {
    const agent = deir(sb, ['project', 'sync', 'off', 'willow-studio'], { cwd: sb.dir, env: { CLAUDECODE: '1' } });
    assert.equal(agent.status, 3);
    assert.match(agent.stderr, /human at a terminal/);
    assert.equal(syncSkipped(sb.deirHome).size, 0);
    const shown = deir(sb, ['project', 'sync', '--json'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.deepEqual(JSON.parse(shown.stdout), { org: 'northwind', project: 'willow-studio', on: true, linked: false });
    const r = deir(sb, ['project', 'sync', 'off', 'willow-studio'], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /sync off/);
    assert.match(r.stdout, /not linked/);
    assert.ok(syncSkipped(sb.deirHome).has('northwind/willow-studio'));
    assert.equal(deir(sb, ['project', 'sync', 'on'], { cwd: repo }).status, 0);
    assert.equal(syncSkipped(sb.deirHome).size, 0);
  });
});
