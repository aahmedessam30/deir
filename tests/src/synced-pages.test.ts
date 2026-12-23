// A synced project's pages on a server: the server has the Northwind project registered but not cloned, a
// linked laptop sends its work, and the project, activity, feature, Office and sessions routes show it, read
// only, with the organization's roles. Also: a feature's agent progress goes up only to a server that says it
// accepts it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import {
  createFeature, createLinkCode, createSession, createUser, eventStore, linkLaptop, linkToken, loadContext, nextBatch, ProjectMatcher, recordSession, recordSpend,
  request, setMember, updateFeature, type SyncProject,
} from '@deir/core';
import { createServerApp, HttpSyncTransport, SyncRunner, type ServerApp } from '@deir/server';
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
  const users: Record<'owner' | 'admin' | 'member' | 'viewer' | 'outsider', string> = { owner: '', admin: '', member: '', viewer: '', outsider: '' };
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
    for (const [role, name] of [['admin', 'Ada Admin'], ['member', 'Sam Carter'], ['viewer', 'Vera Viewer'], ['outsider', 'Olga Outside']] as const) {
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
    recordSpend(laptop.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'backend-builder', usd: 0.4, input_tokens: 100, output_tokens: 20, source: 'claude-code-transcript', session: 'sess-1' });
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

  it('shows its features, approvals, activity, flow, Office and sessions from what the laptop sent', async () => {
    const overview = (await get('member', `${BASE}/overview`)).body;
    assert.equal(overview.project.synced.devices, 1);
    assert.deepEqual(overview.project.synced.people, ['Sam Carter']);
    const f = overview.features.find((x: { slug: string }) => x.slug === 'contact-form');
    assert.equal(f.stage, 'build');
    assert.equal(f.state, 'waiting'); // its G1 waits on you
    assert.equal(f.gates.G1, 'pending');
    assert.equal(f.agents['backend-builder'].status, 'working');
    assert.deepEqual(overview.approvals.map((a: { kind: string; status: string }) => `${a.kind}:${a.status}`), ['G1:pending']);

    const activity = (await get('member', '/api/activity?org=northwind&project=willow-studio')).body;
    assert.ok(activity.events.some((e: { type: string; project: string }) => e.type === 'handoff' && e.project === 'willow-studio'));

    const graph = (await get('member', `${BASE}/features/contact-form/graph`)).body;
    assert.equal(graph.nodes.find((n: { id: string }) => n.id === 'agent:backend-builder')?.status, 'working');
    assert.ok(graph.edges.some((e: { kind: string; observed: boolean }) => e.kind === 'handoff' && e.observed));
    assert.ok(!graph.nodes.some((n: { type: string }) => n.type === 'file'));

    const office = (await get('member', '/api/office?org=northwind&project=willow-studio')).body;
    assert.equal(office.synced.devices, 1);
    assert.equal(office.approvals.length, 1);
    assert.ok(office.recent.length > 0);

    const board = (await get('member', `${BASE}/sessions`)).body;
    assert.equal(board.synced, true);
    assert.deepEqual(board.cards.map((c: { id: string; cost: { usd: number } }) => [c.id, c.cost.usd]), [['sess-1', 0.4]]);
    assert.equal(board.cards[0].cwd, '');
  });

  it('applies membership and roles on every page, and is read only', async () => {
    const reads = [`${BASE}/overview`, `${BASE}/sessions`, `${BASE}/features/contact-form/graph`, '/api/office?org=northwind&project=willow-studio'];
    const cases = [
      { who: 'outsider', read: 403, decide: false },
      { who: 'viewer', read: 200, decide: false },
      { who: 'member', read: 200, decide: false },
      { who: 'admin', read: 200, decide: true },
      { who: 'owner', read: 200, decide: true },
    ] as const;
    for (const c of cases) {
      for (const route of reads) assert.equal((await get(c.who, route)).status, c.read, `${c.who} ${route}`);
      const activity = (await get(c.who, '/api/activity?project=willow-studio')).body;
      assert.equal(activity.events.length > 0, c.read === 200, `${c.who} activity`);
      if (c.read !== 200) continue;
      assert.equal((await get(c.who, `${BASE}/overview`)).body.can.decide, c.decide, `${c.who} can decide`);
      assert.equal((await get(c.who, '/api/office?org=northwind&project=willow-studio')).body.approvals[0].canDecide, c.decide, `${c.who} office`);
    }
    // What changes the project's files is the laptop's: refused here, even for the owner.
    for (const route of [`${BASE}/sessions/contact-form/cleanup`, `${BASE}/features/contact-form/preview`, `${BASE}/heavy/release`]) {
      assert.equal((await get('owner', route, { method: 'POST', body: '{}' })).status, 409, route);
    }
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
});
