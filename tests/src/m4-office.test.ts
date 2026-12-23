// M4, the Office screen's endpoint: GET /api/office (apps/server/src/modules/office). The roster by
// department with each agent's state derived from real events pushed through core (CLI handoff, hooks,
// approvals), the pending approvals, the recent events, and per-organization read permission.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { officeApp, type OfficeTestApp } from './office-app.js';
import {
  buildSessionBoard, createSession, createUser, decide, eventStore, listApprovals, loadContext, localPrincipal, principalFor, setMember, setProjectMember,
  type DeirEvent, type Principal,
} from '@deir/core';
import { officeStatuses, statusesOf, SUBAGENT_MAX_MS, subagentBusyRoles } from '@deir/server';
import { deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

interface OfficeJson {
  org: string | null;
  project: { id: string; name: string };
  company: { id: string; name: string } | null;
  cloned: boolean;
  departments: { id: string; name: string; agents: { id: string; name: string; role: string; status: string; enabled: boolean }[] }[];
  approvals: { id: string; kind: string; title: string; requested_by: string; canDecide: boolean }[];
  recent: DeirEvent[];
}

const base = 'http://127.0.0.1';

const appToken = 'office-route-token-0123456789';

/**
 * The office app with the person chosen per request: the local person through the token (local mode), anyone
 * else through a session of their own (server mode), as the office's auth layer would see them.
 */
function routeApp(home: string, who: () => Principal | null): OfficeTestApp {
  const localApp = officeApp({ home, token: appToken, webDir: null, database: ':memory:' });
  const serverApp = officeApp({ home, mode: 'server', webDir: null, database: ':memory:' });
  const sessions = new Map<string, string>();
  return {
    async request(input, init = {}) {
      const user = who();
      if (!user) return new Response(JSON.stringify({ error: { code: 'not_signed_in', message: 'login required' } }), { status: 401 });
      if (user.id === localPrincipal().id) return localApp.request(input, { ...init, headers: { ...(init.headers as Record<string, string>), 'x-deir-token': appToken } });
      const token = sessions.get(user.id) ?? createSession(user.id, home).token;
      sessions.set(user.id, token);
      return serverApp.request(input, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: `deir_session=${token}` } });
    },
  };
}

describe('office state from events', () => {
  const at = (minAgo: number, now: number) => new Date(now - minAgo * 60_000).toISOString();
  it('reads who an event makes busy, done, blocked or failed; fresh news counts, old news fades to idle, approvals win, disabled agents are off', () => {
    assert.deepEqual(statusesOf({ at: '', type: 'handoff', actor: 'architect', data: { from: 'architect', to: 'backend-builder', status: 'done' } }), [['architect', 'done'], ['backend-builder', 'working']]);
    assert.deepEqual(statusesOf({ at: '', type: 'handoff', data: { from: 'qa-tester', to: 'human', status: 'blocked' } }), [['qa-tester', 'blocked']]);
    assert.deepEqual(statusesOf({ at: '', type: 'file.write', actor: 'backend-builder' }), [['backend-builder', 'working']]);
    assert.deepEqual(statusesOf({ at: '', type: 'gate.result', actor: 'qa-tester', data: { ok: false } }), [['qa-tester', 'failed']]);
    assert.deepEqual(statusesOf({ at: '', type: 'release.marketing_requested' }), [['marketer', 'working']]);
    assert.deepEqual(statusesOf({ at: '', type: 'release.created' }), []);
    // Fresh news counts, old news fades to idle; approvals win; disabled agents are off.
    const now = Date.parse('2026-12-19T12:00:00Z');
    const agents = ['a', 'b', 'c', 'd', 'e', 'f'].map((role) => ({ role, enabled: role !== 'f' }));
    const events: DeirEvent[] = [
      { at: at(3, now), type: 'file.write', actor: 'a' },
      { at: at(30, now), type: 'file.write', actor: 'b' },
      { at: at(120, now), type: 'handoff', actor: 'c', data: { from: 'c', to: 'x', status: 'failed' } },
      { at: at(5, now), type: 'agent.stopped', actor: 'd' },
      { at: at(1, now), type: 'file.read', actor: 'e' },
      { at: at(1, now), type: 'file.read', actor: 'f' },
    ];
    const s = officeStatuses(agents, events, new Set(['e']), now);
    assert.deepEqual(Object.fromEntries([...s].map(([k, v]) => [k, v.status])), { a: 'working', b: 'idle', c: 'failed', d: 'done', e: 'waiting', f: 'off' });
    assert.equal(s.get('a')?.since, at(3, now));
  });

  it('a running sub-agent keeps its role busy until it stops; a session alone makes nobody busy', () => {
    const now = Date.parse('2026-12-19T12:00:00Z');
    const ev = (type: string, actor: string, mins: number, agentId?: string, session = 's1') => ({ type, actor, session, at: at(mins, now), ...(agentId ? { data: { agent_id: agentId } } : {}) });
    const events = [
      ev('session.started', 'chief-of-staff', 30),
      ev('agent.started', 'code-reviewer', 20, 'a1'),
      ev('agent.started', 'security-reviewer', 20, 'a2'),
      ev('agent.stopped', 'security-reviewer', 5, 'a2'), // stopped: done, not busy
      ev('agent.started', 'qa-tester', 15), // no id: closed by a stop of the same role in the same session
      ev('agent.stopped', 'qa-tester', 4),
      ev('agent.started', 'architect', 200, 'a3'), // started over two hours ago, never stopped (a crashed session)
    ];
    const busy = subagentBusyRoles(events, now);
    assert.deepEqual([...busy].sort(), ['code-reviewer']);
    const agents = ['chief-of-staff', 'code-reviewer', 'security-reviewer', 'qa-tester', 'architect'].map((role) => ({ role, enabled: true }));
    const s = officeStatuses(agents, events, new Set(), now, busy);
    assert.deepEqual(Object.fromEntries([...s].map(([k, v]) => [k, v.status])), {
      'chief-of-staff': 'idle', 'code-reviewer': 'working', 'security-reviewer': 'done', 'qa-tester': 'done', architect: 'idle',
    });
    assert.ok(SUBAGENT_MAX_MS >= 60 * 60_000);
  });
});

describe('GET /api/office', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
  });
  after(() => sb.cleanup());

  const get = async (app: { request: (u: string, init?: RequestInit) => Response | Promise<Response> }, q: string) => app.request(`${base}/api/office${q}`);

  it('needs a project and finds it; a fresh project: the departments present, everybody idle, Operations off, the feed has the setup events', async () => {
    const app = routeApp(sb.deirHome, () => localPrincipal());
    assert.equal((await get(app, '')).status, 400);
    assert.equal((await get(app, '?org=northwind&project=nope')).status, 404);
    assert.equal((await get(app, '?project=willow-studio')).status, 404, 'not a standalone project');
    const res = await get(app, '?org=northwind&project=willow-studio');
    assert.equal(res.status, 200);
    const o = (await res.json()) as OfficeJson;
    assert.equal(o.org, 'northwind');
    assert.equal(o.company?.id, 'northwind');
    assert.equal(o.cloned, true);
    assert.deepEqual(o.departments.map((d) => d.id), ['leadership', 'product', 'design', 'engineering', 'quality', 'marketing', 'operations']);
    assert.deepEqual(o.departments.find((d) => d.id === 'quality')?.agents.map((a) => a.id), ['qa-tester', 'security-reviewer', 'devops']);
    const agents = o.departments.flatMap((d) => d.agents);
    assert.equal(agents.length, 24);
    const by = Object.fromEntries(agents.map((a) => [a.id, a]));
    assert.equal(by['code-reviewer']?.name, 'Maat');
    assert.equal(by['code-reviewer']?.role, 'Code reviewer');
    assert.equal(by.marketer?.role, 'Marketer, per release');
    assert.equal(by.finance?.status, 'off');
    assert.equal(by['backend-builder']?.status, 'idle');
    assert.equal(by['chief-of-staff']?.status, 'working', 'creating the feature keeps Horus busy');
    assert.deepEqual(o.approvals, []);
    assert.ok(o.recent.some((e) => e.type === 'feature.created'));
  });

  it('real events through core change the state: a handoff, tool use, an approval request and its decision', async () => {
    const app = routeApp(sb.deirHome, () => localPrincipal());
    const state = async () => {
      const o = (await (await get(app, '?org=northwind&project=willow-studio')).json()) as OfficeJson;
      return { o, by: Object.fromEntries(o.departments.flatMap((d) => d.agents).map((a) => [a.id, a.status])) };
    };

    // Thoth hands research to Isis (the CLI, as an agent would).
    let r = deir(sb, ['handoff', '--feature', 'contact-form', '--from', 'researcher', '--to', 'product-manager', '--note', 'Research: 3 competitor flows'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    let { o, by } = await state();
    assert.equal(by.researcher, 'done');
    assert.equal(by['product-manager'], 'working');
    assert.equal(o.recent[0]?.type, 'handoff');
    assert.equal((o.recent[0]?.data as { note?: string }).note, 'Research: 3 competitor flows');

    // Isis writes the spec (the PostToolUse hook records tool use on feature files).
    const spec = `${repo}/.deir/features/contact-form/spec.md`;
    r = hook(sb, 'post-tool-use', { tool_name: 'Write', agent_type: 'isis', tool_input: { file_path: spec } }, repo);
    assert.equal(r.status, 0, r.stderr);
    ({ o, by } = await state());
    assert.equal(o.recent[0]?.type, 'file.write');
    assert.equal(o.recent[0]?.actor, 'product-manager');
    assert.equal(by['product-manager'], 'working');

    // Isis asks for G1: she waits on you, and Needs you lists it.
    r = deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'contact-form', '--title', 'Spec ready: contact form', '--by', 'product-manager'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    ({ o, by } = await state());
    assert.equal(by['product-manager'], 'waiting');
    assert.equal(o.approvals.length, 1);
    assert.equal(o.approvals[0]?.requested_by, 'product-manager');
    assert.equal(o.approvals[0]?.canDecide, true);
    assert.equal(o.recent[0]?.type, 'approval.requested');

    // The owner approves (as the screen's Approve does): she is no longer waiting.
    const [pending] = listApprovals(repo, { status: 'pending' });
    decide(loadContext(repo, sb.deirHome), pending!.id, 'approved', 'dashboard');
    ({ o, by } = await state());
    assert.deepEqual(o.approvals, []);
    assert.notEqual(by['product-manager'], 'waiting');
    assert.equal(o.recent[0]?.type, 'approval.decided');

    // A failed DoD turns the actor red; a blocked handoff too, and that stays for a day.
    eventStore(repo).append({ type: 'gate.result', actor: 'qa-tester', feature: 'contact-form', data: { gate: 'DoD', ok: false, missing: ['qa.md'] } });
    r = deir(sb, ['handoff', '--feature', 'contact-form', '--from', 'devops', '--to', 'chief-of-staff', '--status', 'blocked', '--note', 'staging DNS'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    ({ by } = await state());
    assert.equal(by['qa-tester'], 'failed');
    assert.equal(by.devops, 'blocked');
    assert.equal(by['chief-of-staff'], 'working');
  });

  it('a session the hooks saw just now is a working card of its own (its desk on the floor), not its role working', async () => {
    const app = routeApp(sb.deirHome, () => localPrincipal());
    const statusOf = async (role: string) => {
      const o = (await (await get(app, '?org=northwind&project=willow-studio')).json()) as OfficeJson;
      return o.departments.flatMap((d) => d.agents).find((a) => a.id === role)?.status;
    };
    assert.equal(await statusOf('mobile-builder'), 'idle');
    // A session as the mobile builder starts (SessionStart records it); it touches no feature file.
    const r = hook(sb, 'session-start', { session_id: 'sess-mobile-1', agent_type: 'mobile-builder', source: 'startup' }, repo);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(await statusOf('mobile-builder'), 'idle', 'the session has its own desk; the role is not drawn for it');
    const card = buildSessionBoard(loadContext(repo).project, { home: sb.deirHome, prLookup: () => null }).cards.find((c) => c.id === 'sess-mobile-1');
    assert.equal(card?.role, 'mobile-builder');
    assert.equal(card?.status, 'working', 'the tabs and the floor show the session working');
  });

  it('read permission per organization and per project; deciding needs the right role', async () => {
    const viewer = createUser({ name: 'Vera', email: 'viewer@example.com', password: 'viewer-password-1' }, sb.deirHome);
    const outsider = createUser({ name: 'Otto', email: 'out@example.com', password: 'outsider-password' }, sb.deirHome);
    const guest = createUser({ name: 'Gus', email: 'guest@example.com', password: 'guest-password-1' }, sb.deirHome);
    setMember('northwind', viewer.id, 'viewer', sb.deirHome);
    setProjectMember('northwind', 'willow-studio', guest.id, 'member', sb.deirHome);
    deir(sb, ['approval', 'request', '--kind', 'G2', '--feature', 'contact-form', '--title', 'Plan v2', '--by', 'architect'], { cwd: repo });
    let who: Principal | null = null;
    const app = routeApp(sb.deirHome, () => who);
    const q = '?org=northwind&project=willow-studio';

    who = principalFor(outsider.id, sb.deirHome);
    const denied = await get(app, q);
    assert.equal(denied.status, 403);
    assert.match(((await denied.json()) as { error: { message: string } }).error.message, /not allowed/);
    assert.equal((await get(app, '?org=northwind&project=nope')).status, 403, 'no hint whether a project exists');

    who = principalFor(viewer.id, sb.deirHome);
    const asViewer = (await (await get(app, q)).json()) as OfficeJson;
    assert.equal(asViewer.approvals[0]?.canDecide, false, 'a viewer reads but does not decide');

    who = principalFor(guest.id, sb.deirHome);
    const asGuest = await get(app, q);
    assert.equal(asGuest.status, 200, 'a project member reads its project');
    assert.equal(((await asGuest.json()) as OfficeJson).approvals[0]?.canDecide, false);
  });

  it('a project that is not on this machine yet shows its organization roster, nobody busy', async () => {
    // Registered through the office API (no clone yet), as Add Project does.
    const res = await officeApp({ home: sb.deirHome, token: 'office-token-0123456789' }).request(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'x-deir-token': 'office-token-0123456789', 'content-type': 'application/json' },
      body: JSON.stringify({ org: 'northwind', id: 'northwind-web', name: 'Northwind web' }),
    });
    assert.equal(res.status, 201, await res.text());
    const o = (await (await get(routeApp(sb.deirHome, () => localPrincipal()), '?org=northwind&project=northwind-web')).json()) as OfficeJson;
    assert.equal(o.cloned, false);
    assert.equal(o.departments.flatMap((d) => d.agents).length, 24);
    assert.ok(o.departments.flatMap((d) => d.agents).every((a) => a.status === 'idle' || a.status === 'off'));
    assert.deepEqual(o.recent, []);
  });

  it('the office app serves it in local mode with the token, and refuses it without', async () => {
    const token = 'office-token-0123456789';
    const app = officeApp({ home: sb.deirHome, token });
    const res = await app.request(`${base}/api/office?org=northwind&project=willow-studio`, { headers: { 'x-deir-token': token } });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as OfficeJson).project.id, 'willow-studio');
    assert.equal((await app.request(`${base}/api/office?org=northwind&project=willow-studio`)).status, 403, 'the token is still required');
  });
});
