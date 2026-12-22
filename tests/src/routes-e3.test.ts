// Approvals and notices, answered by Nest. Every approval the person can read (with canDecide), the
// ?status= filter, deciding one (400 for a bad decision, 404 for an unknown or unreadable one, 409 when it is
// decided already, 403 for someone who cannot decide), and the heavy-lock notices of the last two days.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createSession, createUser, eventStore, requestApproval, setMember } from '@deir/core';
import { isApiRoute } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'e3-token-0123456789abcdef01234';
const local = 'http://127.0.0.1';
const read = { 'x-deir-token': token };
const write = { ...read, 'content-type': 'application/json', origin: local };

type Row = { id: string; status: string; company: string; project: string; feature_title: string | null; canDecide: boolean };

describe('E3 routes are answered by Nest', () => {
  it('lists them as moved', () => {
    assert.ok(isApiRoute('GET', '/api/approvals?status=pending'));
    assert.ok(isApiRoute('GET', '/api/notices'));
    assert.ok(isApiRoute('POST', '/api/approvals/apr-1/decide'));
  });
});

describe('approvals and notices in local mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let first: string;
  let second: string;
  before(() => {
    sb = sandbox();
    const root = initProject(sb);
    first = requestApproval(root, { kind: 'G1', title: 'Approve scope: contact form', requested_by: 'chief-of-staff' }).id;
    second = requestApproval(root, { kind: 'G2', title: 'Approve the plan', requested_by: 'chief-of-staff' }).id;
    const events = eventStore(root, sb.deirHome);
    events.append({ type: 'heavy.taken', actor: 'deir', data: { label: 'tests', command: 'npm test', kind: 'tests', waited_since: new Date().toISOString() } });
    events.append({ type: 'heavy.released', actor: 'deir', data: { label: 'build', auto: true, reason: 'the session stopped' } });
    events.append({ type: 'heavy.taken', actor: 'deir', data: { label: 'no wait', command: 'npm run build' } });
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('lists every approval with where it is and canDecide; ?status= filters', async () => {
    const all = (await (await app.request(`${local}/api/approvals`, { headers: read })).json()) as Row[];
    assert.deepEqual(all.map((a) => a.id).sort(), [first, second].sort());
    assert.ok(all.every((a) => a.company === 'northwind' && a.project === 'willow-studio' && a.canDecide && a.feature_title === null));
    const done = (await (await app.request(`${local}/api/approvals?status=approved`, { headers: read })).json()) as Row[];
    assert.deepEqual(done, []);
  });

  it('decides one; a bad decision is 400, an unknown id 404, a second decision 409', async () => {
    const bad = await app.request(`${local}/api/approvals/${first}/decide`, { method: 'POST', headers: write, body: JSON.stringify({ decision: 'maybe' }) });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: { code: 'bad_request', message: 'decision must be "approve" or "reject"' } });
    const ok = await app.request(`${local}/api/approvals/${first}/decide`, { method: 'POST', headers: write, body: JSON.stringify({ decision: 'approve', note: 'go' }) });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { status: string }).status, 'approved');
    const again = await app.request(`${local}/api/approvals/${first}/decide`, { method: 'POST', headers: write, body: JSON.stringify({ decision: 'reject' }) });
    assert.equal(again.status, 409);
    assert.deepEqual(await again.json(), { error: { code: 'approval_already_decided', message: `approval ${first} is already approved` } });
    const none = await app.request(`${local}/api/approvals/apr-nope/decide`, { method: 'POST', headers: write, body: JSON.stringify({ decision: 'reject' }) });
    assert.equal(none.status, 404);
    assert.deepEqual(await none.json(), { error: { code: 'not_found', message: 'no approval apr-nope' } });
    const approved = (await (await app.request(`${local}/api/approvals?status=approved`, { headers: read })).json()) as Row[];
    assert.deepEqual(approved.map((a) => a.id), [first]);
  });

  it('notices: a turn that came after waiting and a lock freed for a stopped session, not a plain take', async () => {
    const n = (await (await app.request(`${local}/api/notices`, { headers: read })).json()) as { kind: string; label: string; what: string | null; project: string }[];
    assert.deepEqual(n.map((x) => x.kind).sort(), ['heavy.freed', 'heavy.turn']);
    const turn = n.find((x) => x.kind === 'heavy.turn');
    assert.equal(turn?.what, 'tests');
    assert.equal(turn?.project, 'willow-studio');
  });
});

describe('approvals in server mode', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let viewer: string;
  let outsider: string;
  let id: string;
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    const root = initProject(sb);
    id = requestApproval(root, { kind: 'G1', title: 'Approve scope', requested_by: 'chief-of-staff' }).id;
    const v = createUser({ name: 'Willow Lee', email: 'willow@example.com', password: 'a-long-password-2' }, sb.deirHome);
    const o = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-3' }, sb.deirHome);
    setMember('northwind', v.id, 'viewer', sb.deirHome);
    viewer = `deir_session=${createSession(v.id, sb.deirHome).token}`;
    outsider = `deir_session=${createSession(o.id, sb.deirHome).token}`;
    app = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it('a viewer sees it but cannot decide it; someone outside gets 404 and an empty list', async () => {
    const seen = (await (await app.request(`${base}/api/approvals`, { headers: { cookie: viewer } })).json()) as Row[];
    assert.deepEqual(seen.map((a) => [a.id, a.canDecide]), [[id, false]]);
    const w = { 'content-type': 'application/json', origin: base };
    const body = JSON.stringify({ decision: 'approve' });
    assert.equal((await app.request(`${base}/api/approvals/${id}/decide`, { method: 'POST', headers: { ...w, cookie: viewer }, body })).status, 403);
    assert.equal((await app.request(`${base}/api/approvals/${id}/decide`, { method: 'POST', headers: { ...w, cookie: outsider }, body })).status, 404);
    assert.deepEqual(await (await app.request(`${base}/api/approvals`, { headers: { cookie: outsider } })).json(), []);
  });
});
