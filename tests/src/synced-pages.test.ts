// A synced project's pages on a server: the server has the Northwind project registered but not cloned, a
// linked laptop sends its work, and the project, activity, feature, Office and sessions routes show it, read
// only, with the organization's roles. Also: a feature's agent progress and the heavy lock go up only to a
// server that says it accepts them, and a clone the server has too is not what the pages show.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import {
  createFeature, createLinkCode, createSession, createUser, eventStore, heavyItems, joinHeavyLine, leaveHeavyLine, linkLaptop, linkToken, loadContext, nextBatch, ProjectMatcher,
  readHeavyLock, recordSession, recordSpend, releaseHeavyLock, request, setMember, setProjectTextSharing, tryTakeHeavyLock, updateFeature, type SyncProject,
} from '@deir/core';
import { createServerApp, HttpSyncTransport, SyncRunner, syncedLocks, type ServerApp } from '@deir/server';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const NW: SyncProject = { org: 'northwind', id: 'willow-studio' };
const BASE = '/api/companies/northwind/projects/willow-studio';

describe('a synced project on the server', () => {
  let server: Sandbox;
  let laptop: Sandbox;
  let app: ServerApp;
  let httpServer: http.Server;
  let url = '';
  let root = '';
  const users: Record<'owner' | 'admin' | 'approver' | 'member' | 'viewer' | 'outsider', string> = { owner: '', admin: '', approver: '', member: '', viewer: '', outsider: '' };
  const get = async (who: keyof typeof users, route: string, init: RequestInit = {}) => {
    const res = await fetch(`${url}${route}`, {
      ...init,
      headers: { cookie: `deir_session=${createSession(users[who], server.deirHome).token}`, origin: url, 'content-type': 'application/json' },
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, any> };
  };

  before(async () => {
    server = sandbox();
    // Registered on the server, with no clone there: the repo folder is gone.
    fs.rmSync(initProject(server), { recursive: true, force: true });
    users.owner = createUser({ name: 'Northwind Owner', email: 'owner@example.com', password: 'a-long-password-1', workspaceOwner: true }, server.deirHome).id;
    for (const [role, name] of [['admin', 'Ada Admin'], ['approver', 'Avery Approver'], ['member', 'Sam Carter'], ['viewer', 'Vera Viewer'], ['outsider', 'Olga Outside']] as const) {
      users[role] = createUser({ name, email: `${role}@example.com`, password: 'a-long-password-1' }, server.deirHome).id;
      if (role !== 'outsider') setMember('northwind', users[role], role, server.deirHome);
    }
    app = await createServerApp({ home: server.deirHome, mode: 'server', pollMs: 20 });
    httpServer = http.createServer(app.handler);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

    // The laptop: Sam's, linked, with a feature in build, a session on it, a pending G1, a handoff and spend.
    laptop = sandbox();
    root = initProject(laptop);
    await linkLaptop({ serverUrl: url, code: createLinkCode(users.member, server.deirHome).code, deviceName: 'willow-studio-mbp', home: laptop.deirHome });
    createFeature(root, { title: 'Contact form', slug: 'contact-form', lane: 'full' });
    updateFeature(root, 'contact-form', (f) => {
      f.stage = 'build';
      f.agents['backend-builder'] = { status: 'working', at: new Date().toISOString(), note: 'NOTE-stays-on-the-laptop' };
    });
    recordSession(root, { id: 'sess-1', kind: 'work', role: 'backend-builder', feature: 'contact-form', cwd: root });
    eventStore(root, laptop.deirHome).append({ type: 'handoff', actor: 'architect', feature: 'contact-form', session: 'sess-1', data: { from: 'architect', to: 'backend-builder', status: 'done' } });
    request(loadContext(root, laptop.deirHome), { kind: 'G1', title: 'Approve scope: contact form', feature: 'contact-form', requested_by: 'architect' });
    request(loadContext(root, laptop.deirHome), { kind: 'budget', title: 'Raise the budget', requested_by: 'chief-of-staff' });
    recordSpend(laptop.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'backend-builder', usd: 0.4, input_tokens: 100, output_tokens: 20, source: 'claude-code-transcript', session: 'sess-1', feature: 'contact-form' });
    const r = await new SyncRunner({ home: laptop.deirHome, transport: new HttpSyncTransport(url, () => linkToken(laptop.deirHome)), stream: false }).runOnce();
    assert.equal(r.outcome, 'ok');
  });

  after(async () => {
    await new Promise<void>((done) => {
      httpServer.close(() => done());
      httpServer.closeAllConnections();
    });
    await app.close();
    laptop.cleanup();
    server.cleanup();
  });

  it("sends a feature's agent progress only to a server that accepts it, never the notes", () => {
    updateFeature(root, 'contact-form', () => {}); // puts the feature in line again
    for (const [accepts, has] of [[[], false], [['feature.progress'], true]] as const) {
      const payload = nextBatch(laptop.deirHome, 'dev-1', new ProjectMatcher([NW], laptop.deirHome, accepts)).items.find((i) => i.kind === 'feature')!.payload;
      assert.equal('agents' in payload, has, `accepts ${JSON.stringify(accepts)}`);
      assert.ok(!JSON.stringify(payload).includes('NOTE-stays-on-the-laptop'));
    }
  });

  it('sends the feature of a spend only to a server that accepts it, which shows its cost read only', async () => {
    recordSpend(laptop.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'qa', usd: 0, input_tokens: 0, output_tokens: 0, source: 'claude-code-transcript', feature: 'contact-form' });
    for (const [accepts, has] of [[['feature.progress', 'heavy.lock'], false], [['spend.feature'], true]] as const) {
      const payload = nextBatch(laptop.deirHome, 'dev-1', new ProjectMatcher([NW], laptop.deirHome, accepts)).items.find((i) => i.kind === 'spend')!.payload;
      assert.equal('feature' in payload, has, `accepts ${JSON.stringify(accepts)}`);
    }
    const cost = (await get('owner', `${BASE}/features/contact-form/cost`)).body;
    assert.deepEqual([cost.spent_usd, cost.agents[0].role, cost.synced, cost.can_manage_budget], [0.4, 'backend-builder', true, false]);
    assert.equal((await get('owner', `${BASE}/features/contact-form/budget`, { method: 'PUT', body: '{"mode":"unlimited"}' })).status, 409);
  });

  it('shows its features, approvals, activity, flow, Office and sessions from what the laptop sent', async () => {
    const overview = (await get('member', `${BASE}/overview`)).body;
    assert.equal(overview.project.synced.devices, 1);
    assert.deepEqual(overview.project.synced.people, ['Sam Carter']);
    const f = overview.features.find((x: { slug: string }) => x.slug === 'contact-form');
    assert.equal(f.stage, 'build');
    assert.equal(f.state, 'waiting'); // its G1 waits on you
    assert.equal(f.gates.G1, 'pending');
    assert.equal(f.agents['backend-builder'].status, 'working');
    assert.deepEqual(overview.approvals.map((a: { kind: string; status: string }) => `${a.kind}:${a.status}`).sort(), ['G1:pending', 'budget:pending']);

    const activity = (await get('member', '/api/activity?org=northwind&project=willow-studio')).body;
    assert.ok(activity.events.some((e: { type: string; project: string }) => e.type === 'handoff' && e.project === 'willow-studio'));

    const graph = (await get('member', `${BASE}/features/contact-form/graph`)).body;
    assert.equal(graph.nodes.find((n: { id: string }) => n.id === 'agent:backend-builder')?.status, 'working');
    assert.ok(graph.edges.some((e: { kind: string; observed: boolean }) => e.kind === 'handoff' && e.observed));
    assert.ok(!graph.nodes.some((n: { type: string }) => n.type === 'file'));

    const office = (await get('member', '/api/office?org=northwind&project=willow-studio')).body;
    assert.equal(office.synced.devices, 1);
    assert.equal(office.approvals.length, 2);
    assert.ok(office.recent.length > 0);

    const board = (await get('member', `${BASE}/sessions`)).body;
    assert.equal(board.synced, true);
    assert.deepEqual(board.cards.map((c: { id: string; cost: { usd: number } }) => [c.id, c.cost.usd]), [['sess-1', 0.4]]);
    assert.equal(board.cards[0].cwd, '');
  });

  it('applies membership and roles on every page, and is read only', async () => {
    const reads = [`${BASE}/overview`, `${BASE}/sessions`, `${BASE}/features/contact-form/graph`, '/api/office?org=northwind&project=willow-studio'];
    const cases = [
      { who: 'outsider', read: 403, decides: [] },
      { who: 'viewer', read: 200, decides: [] },
      { who: 'member', read: 200, decides: [] },
      { who: 'approver', read: 200, decides: ['G1'] },
      { who: 'admin', read: 200, decides: ['G1'] },
      { who: 'owner', read: 200, decides: ['G1', 'budget'] },
    ] as const;
    for (const c of cases) {
      for (const route of reads) assert.equal((await get(c.who, route)).status, c.read, `${c.who} ${route}`);
      const activity = (await get(c.who, '/api/activity?project=willow-studio')).body;
      assert.equal(activity.events.length > 0, c.read === 200, `${c.who} activity`);
      if (c.read !== 200) continue;
      for (const route of [`${BASE}/overview`, '/api/office?org=northwind&project=willow-studio']) {
        const approvals = (await get(c.who, route)).body.approvals as { kind: string; canDecide: boolean }[];
        assert.deepEqual(approvals.filter((a) => a.canDecide).map((a) => a.kind).sort(), c.decides, `${c.who} ${route}`);
      }
    }
    // What changes the project's files is the laptop's: refused here, even for the owner.
    for (const route of [`${BASE}/sessions/contact-form/cleanup`, `${BASE}/features/contact-form/preview`, `${BASE}/heavy/release`]) {
      assert.equal((await get('owner', route, { method: 'POST', body: '{}' })).status, 409, route);
    }
  });

  it("shows the laptop's heavy lock, sent only to a server that accepts it, with no command and no release", async () => {
    const command = 'npm test -- COMMAND-stays-on-the-laptop';
    assert.ok(tryTakeHeavyLock(root, { label: 'contact-form', feature: 'contact-form', session: 'sess-1', command }).ok);
    joinHeavyLine(root, { label: 'terminal', command });
    assert.deepEqual(heavyItems(laptop.deirHome, 'dev-1', new ProjectMatcher([NW], laptop.deirHome, ['feature.progress'])), []);
    const sync = () => new SyncRunner({ home: laptop.deirHome, transport: new HttpSyncTransport(url, () => linkToken(laptop.deirHome)), stream: false }).runOnce();
    assert.equal((await sync()).outcome, 'ok');

    const board = (await get('viewer', `${BASE}/sessions`)).body;
    const { since } = readHeavyLock(root)!;
    assert.equal(board.locks.length, 1);
    const { reported_at: _at, ...lock } = board.locks[0];
    assert.deepEqual(lock, { person: 'Sam Carter', holder: { label: 'contact-form', session: 'sess-1', since }, waiting: 1, last_known: false });
    assert.equal(board.cards[0].heavy, 'holds');
    assert.ok(!JSON.stringify(board).includes('COMMAND-stays-on-the-laptop'));
    assert.equal((await get('owner', `${BASE}/heavy/release`, { method: 'POST', body: '{}' })).status, 409);
    // A laptop that stops reporting: what it last said, marked as such, then nothing.
    const later = (ms: number) => syncedLocks(server.deirHome, 'northwind/willow-studio', Date.now() + ms).map((l) => l.last_known);
    assert.deepEqual([later(4 * 60_000), later(25 * 3_600_000)], [[true], []]);

    releaseHeavyLock(root);
    leaveHeavyLine(root);
    await sync();
    const freed = (await get('viewer', `${BASE}/sessions`)).body.locks[0];
    assert.deepEqual([freed.holder, freed.waiting], [null, 0]);
  });

  it('streams new synced events to the people who can read the project', async () => {
    const seen = async (who: keyof typeof users): Promise<boolean> => {
      const ctrl = new AbortController();
      const res = await fetch(`${url}/api/events`, { headers: { cookie: `deir_session=${createSession(users[who], server.deirHome).token}` }, signal: ctrl.signal });
      const reader = res.body!.getReader();
      let text = '';
      let sent = false;
      const end = Date.now() + 3000;
      try {
        while (Date.now() < end && !text.includes('"type":"gate.result"')) {
          const part = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 300))]);
          if (part && !part.done) text += new TextDecoder().decode(part.value);
          if (!sent && text.includes('event: ready')) {
            sent = true;
            eventStore(root, laptop.deirHome).append({ type: 'gate.result', actor: 'qa', feature: 'contact-form', data: { gate: 'DoD', ok: false } });
            await new SyncRunner({ home: laptop.deirHome, transport: new HttpSyncTransport(url, () => linkToken(laptop.deirHome)), stream: false }).runOnce();
          }
        }
      } finally {
        ctrl.abort();
      }
      return text.includes('"type":"gate.result"');
    };
    assert.equal(await seen('viewer'), true);
    assert.equal(await seen('outsider'), false);
  });

  it("shows a feature's criteria on the Features page, their text only while the project shares it, and decides its draft", async () => {
    fs.writeFileSync(path.join(root, '.deir/features/contact-form/spec.md'), '# Spec\n- AC-1: TEXT-of-a-criterion\n');
    updateFeature(root, 'contact-form', () => {});
    const sync = async () => assert.equal((await new SyncRunner({ home: laptop.deirHome, transport: new HttpSyncTransport(url, () => linkToken(laptop.deirHome)), stream: false }).runOnce()).outcome, 'ok');
    await sync();
    const row = (await get('member', '/api/features')).body.features.find((f: { slug: string }) => f.slug === 'contact-form');
    assert.deepEqual([row.criteria.total, row.laptop.name, row.waiting.map((w: { kind: string }) => w.kind)], [1, 'willow-studio-mbp', ['G1']]);
    const item = async () => (await get('member', `${BASE}/features/contact-form`)).body;
    let f = await item();
    assert.deepEqual([f.synced, f.text_shared, f.facts.criteria[0].id, f.facts.criteria[0].text], [true, false, 'AC-1', null]);
    assert.ok(!JSON.stringify(f).includes('TEXT-of-a-criterion'));
    setProjectTextSharing(NW, true, laptop.deirHome);
    await sync();
    f = await item();
    assert.deepEqual([f.text_shared, f.facts.criteria[0].text], [true, 'TEXT-of-a-criterion']);
    setProjectTextSharing(NW, false, laptop.deirHome);
    await sync();
    assert.equal((await item()).facts.criteria[0].text, null, 'turned off: the server forgets the text');

    // The criteria, the rounds and the kind are changed on the laptop; the one approval goes down to it like any other.
    for (const route of ['criteria', 'resume', 'kind']) assert.equal((await get('owner', `${BASE}/features/contact-form/${route}`, { method: 'POST', body: '{"id":"AC-1","text":"x","kind":"fix"}' })).status, 409, route);
    assert.equal((await get('member', `${BASE}/features/contact-form/approve`, { method: 'POST', body: '{"decision":"approve"}' })).status, 403);
    const decided = await get('approver', `${BASE}/features/contact-form/approve`, { method: 'POST', body: '{"decision":"approve"}' });
    assert.deepEqual([decided.status, decided.body.decided.map((a: { kind: string }) => a.kind)], [200, ['G1']]);
  });

  it("keeps showing the laptops' data when the server has its own clone, says so, and changes nothing in it", async () => {
    // The server's clone, with its own feature, approval and spend.
    const clone = initProject(server);
    createFeature(clone, { title: 'Only on the server', slug: 'server-only', lane: 'full' });
    request(loadContext(clone, server.deirHome), { kind: 'G1', title: 'Server approval', feature: 'server-only', requested_by: 'architect' });
    recordSpend(server.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'architect', usd: 9, input_tokens: 1, output_tokens: 1, source: 'claude-code-transcript' });
    assert.ok(tryTakeHeavyLock(clone, { label: 'server-only', command: 'npm test' }).ok);

    const overview = (await get('owner', `${BASE}/overview`)).body;
    assert.equal(overview.project.synced.server_copy, true);
    assert.deepEqual(overview.features.map((f: { slug: string }) => f.slug), ['contact-form']);
    assert.equal(overview.project.spent_today_usd, 0.4);
    const board = (await get('owner', `${BASE}/sessions`)).body;
    assert.deepEqual([board.synced, board.server_copy, board.locks[0].holder], [true, true, null]);
    assert.equal((await get('owner', `${BASE}/features/server-only/graph`)).status, 404);
    for (const route of ['/api/approvals', '/api/office?org=northwind&project=willow-studio', '/api/home', '/api/activity']) {
      assert.ok(!JSON.stringify((await get('owner', route)).body).includes('server-only'), route);
    }
    for (const route of [`${BASE}/heavy/release`, `${BASE}/features/server-only/preview`, `${BASE}/staff`]) {
      assert.equal((await get('owner', route, { method: 'POST', body: '{}' })).status, 409, route);
    }
    assert.ok(readHeavyLock(clone), 'the lock of the clone is still held');
  });
});
