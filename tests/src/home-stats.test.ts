// The home screen's stat tiles count what the office records: a feature is done when a shipped release
// holds it or its PR was merged (counted in the week it happened), an agent works while it holds a handoff
// or while its sub-agent runs, and every count covers only the projects the person may read.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { addToRelease, createSession, createUser, doneTimes, endSession, featureState, homeDb, loadFeature, newRelease, projectKey, recordSession, setProjectMember, type Release } from '@deir/core';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { deir, gitRepo, hook, initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'home-stats-token-0123456789';
const local = 'http://127.0.0.1:4417';
const base = 'http://office.test';
const headers = { 'x-deir-token': token, 'content-type': 'application/json' };

type Json = Record<string, unknown> & { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Mark a release shipped at `at`, the way shipRelease stores it. */
function shipAt(sb: Sandbox, root: string, version: string, at: string): void {
  const db = homeDb(sb.deirHome);
  const row = db.get('SELECT release_json FROM releases WHERE project = ? AND version = ?', projectKey(root), version) as { release_json: string };
  const rel = { ...(JSON.parse(row.release_json) as Release), status: 'shipped', shipped_at: at };
  db.run('UPDATE releases SET release_json = ? WHERE project = ? AND version = ?', JSON.stringify(rel), projectKey(root), version);
}

/** A work session of a feature whose PR was merged. */
function mergedPr(root: string, id: string, feature: string): void {
  recordSession(root, { id, kind: 'work', role: 'chief-of-staff', feature, cwd: root });
  endSession(root, id, 'merged');
}

describe('home stats: done, in progress, blocked, agents working', () => {
  let sb: Sandbox;
  let repo: string;
  let app: OfficeTestApp;
  const home = async (): Promise<Json> => {
    const res = await app.request(`${local}/api/home`, { headers });
    assert.equal(res.status, 200);
    return ((await res.json()) as Json).stats;
  };

  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    for (const t of ['Contact form', 'Project gallery', 'Booking calendar', 'Footer links', 'Old banner']) deir(sb, ['feature', 'new', t], { cwd: repo });
    deir(sb, ['handoff', '--feature', 'contact-form', '--from', 'horus', '--to', 'thoth'], { cwd: repo });
    deir(sb, ['handoff', '--feature', 'project-gallery', '--from', 'horus', '--to', 'thoth', '--status', 'blocked', '--note', 'needs photos'], { cwd: repo });
    // Booking calendar reached the merge step and its PR was merged.
    deir(sb, ['handoff', '--feature', 'booking-calendar', '--from', 'horus', '--to', 'human'], { cwd: repo });
    mergedPr(repo, 'sess-booking', 'booking-calendar');
    // Footer links shipped in a release today; Old banner shipped long ago.
    newRelease(repo, '1.0.0');
    addToRelease(repo, '1.0.0', 'old-banner');
    shipAt(sb, repo, '1.0.0', '2020-01-06T10:00:00.000Z');
    newRelease(repo, '1.1.0');
    addToRelease(repo, '1.1.0', 'footer-links');
    shipAt(sb, repo, '1.1.0', new Date().toISOString());
    app = officeApp({ home: sb.deirHome, token, pollMs: 20 });
  });
  after(() => sb.cleanup());

  it('counts features done this week from merged PRs and shipped releases, not from the stage alone', async () => {
    const s = await home();
    assert.equal(s.done_this_week, 2, 'booking-calendar (merged) and footer-links (shipped today); old-banner shipped in 2020');
    assert.equal(s.in_progress, 2, 'contact-form and project-gallery; merged and shipped features are not in progress');
    assert.deepEqual(s.in_progress_by_org, { Northwind: 2 });
  });

  it('counts blocked work and who holds it', async () => {
    const s = await home();
    assert.equal(s.blocked, 1);
    assert.deepEqual(s.blocked_projects, ['willow-studio']);
    assert.equal(s.agents_working, 1, 'Thoth holds the contact form');
    assert.equal(s.working_projects, 1);
  });

  it('counts a running sub-agent on open work, and stops counting it when it stops', async () => {
    // A handoff makes the contact form the active feature again; Ptah's sub-agent starts on it.
    deir(sb, ['handoff', '--feature', 'contact-form', '--from', 'thoth', '--to', 'isis'], { cwd: repo });
    hook(sb, 'subagent-start', { session_id: 'sess-a', agent_id: 'a1', agent_type: 'ptah' }, repo);
    let s = await home();
    assert.equal(s.agents_working, 3, 'Isis holds the contact form and Ptah runs on it; Thoth still holds the gallery');
    hook(sb, 'subagent-stop', { session_id: 'sess-a', agent_id: 'a1', agent_type: 'ptah' }, repo);
    s = await home();
    assert.equal(s.agents_working, 2);
  });

  it('marks a feature done by its merged PR or shipped release, at the time it happened', () => {
    const f = loadFeature(repo, 'booking-calendar');
    assert.equal(featureState(f, false), 'waiting', 'at the merge step until the merge is seen');
    assert.equal(featureState(f, false, true), 'done');
    const rel = (features: string[], shipped_at?: string): Release => ({ version: 'x', title: '', status: shipped_at ? 'shipped' : 'draft', features, marketing: 'none', created_at: '2026-01-01T00:00:00.000Z', ...(shipped_at ? { shipped_at } : {}) });
    const at = doneTimes(
      [rel(['a'], '2026-03-02T00:00:00.000Z'), rel(['b'])],
      [{ feature: 'a', ended_at: '2026-03-01T00:00:00.000Z', ended_reason: 'merged' }, { feature: 'c', ended_at: '2026-03-03T00:00:00.000Z', ended_reason: 'cleanup' }],
    );
    assert.deepEqual([...at], [['a', '2026-03-01T00:00:00.000Z']], 'the first of merge and ship; a draft release or a cleanup is not done');
  });
});

describe('home stats: only the projects the person may read', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  const cookies: Record<string, string> = {};
  const stats = async (who: string): Promise<Json> => {
    const res = await app.request(`${base}/api/home`, { headers: { cookie: cookies[who] ?? '' } });
    assert.equal(res.status, 200);
    return ((await res.json()) as Json).stats;
  };

  before(() => {
    sb = sandbox();
    const web = initProject(sb);
    const shop = gitRepo(sb, 'shop');
    deir(sb, ['init', '--company', 'northwind', '--project', 'northwind-shop', '--name', 'Northwind shop', '--all-agents'], { cwd: shop });
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: web });
    deir(sb, ['handoff', '--feature', 'contact-form', '--from', 'horus', '--to', 'thoth'], { cwd: web });
    deir(sb, ['feature', 'new', 'Order emails'], { cwd: web });
    mergedPr(web, 'sess-web', 'order-emails');
    deir(sb, ['feature', 'new', 'Checkout fix'], { cwd: shop });
    deir(sb, ['handoff', '--feature', 'checkout-fix', '--from', 'horus', '--to', 'thoth', '--status', 'blocked', '--note', 'needs a card'], { cwd: shop });
    const owner = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'sam-password-1', workspaceOwner: true }, sb.deirHome);
    const guest = createUser({ name: 'Guest', email: 'guest@example.com', password: 'guest-password-1' }, sb.deirHome);
    setProjectMember('northwind', 'northwind-shop', guest.id, 'viewer', sb.deirHome);
    for (const [k, u] of Object.entries({ owner, guest })) cookies[k] = `deir_session=${createSession(u.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server' });
  });
  after(() => sb.cleanup());

  it('the owner sees every project, a project guest only theirs', async () => {
    const owner = await stats('owner');
    assert.equal(owner.done_this_week, 1);
    assert.equal(owner.in_progress, 2);
    assert.equal(owner.blocked, 1);
    assert.equal(owner.agents_working, 2, 'Thoth holds work in each project');
    const guest = await stats('guest');
    assert.equal(guest.done_this_week, 0, 'the merged feature is in a project the guest cannot read');
    assert.equal(guest.in_progress, 1);
    assert.equal(guest.blocked, 1);
    assert.deepEqual(guest.blocked_projects, ['northwind-shop']);
    assert.equal(guest.agents_working, 1);
  });
});
