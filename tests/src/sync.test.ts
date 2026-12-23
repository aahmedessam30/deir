// Sync between a linked laptop and its server: the outbox the triggers fill, the allowlist of what goes up,
// the server's ingest (idempotency, newer-wins, membership), decisions coming down, conflicts, retries with
// backoff, the first-link history and the cleanups. A real server app runs in this process (server mode, its
// own DEIR_HOME) on a loopback port; the laptop is a second DEIR_HOME with the same Northwind project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import {
  applyDownItem, approvalPayload, createLinkCode, createSession, createUser, decide, EVENT_DATA_KEYS, eventPayload, eventStore, featurePayload, getApproval,
  heavyPayload, homeDb, isApproved, linkLaptop, linkStatus, linkToken, loadContext, nextBatch, outboxStatus, ProjectMatcher, pruneOutbox, recordSpend, request,
  revokeDevice, sessionPayload, setMember, setProjectSync, spendPayload, unlinkLaptop, type DownItem, type PushItem, type PushResult, type SyncProject,
} from '@deir/core';
import { BACKOFF_MAX_MS, cleanDown, createServerApp, HttpSyncTransport, SyncRunner, TransportError, type ServerApp, type SyncTransport } from '@deir/server';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

const NW: SyncProject = { org: 'northwind', id: 'willow-studio' };

interface TestServer {
  url: string;
  app: ServerApp;
  close(): Promise<void>;
}

async function startTestServer(home: string): Promise<TestServer> {
  const app = await createServerApp({ home, mode: 'server', pollMs: 20 });
  const server = http.createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    app,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

/** A transport that records every push and can fail the next n calls (the server "down"). */
class TestTransport implements SyncTransport {
  pushes: number[] = [];
  failNext = 0;
  constructor(readonly inner: SyncTransport) {}
  #maybeFail(): void {
    if (this.failNext > 0) {
      this.failNext--;
      throw new TransportError(0, 'server_unreachable', 'cannot reach the server (test)');
    }
  }
  async projects() {
    this.#maybeFail();
    return this.inner.projects();
  }
  async push(items: PushItem[]): Promise<PushResult[]> {
    this.#maybeFail();
    this.pushes.push(items.length);
    return this.inner.push(items);
  }
  async pull(cursor: number, limit?: number) {
    this.#maybeFail();
    return this.inner.pull(cursor, limit);
  }
  stream(cursor: number, onItem: (item: DownItem) => void, signal: AbortSignal) {
    return this.inner.stream(cursor, onItem, signal);
  }
}

const outboxRows = (home: string) => homeDb(home).all<{ kind: string; status: string; row_key: string }>('SELECT kind, status, row_key FROM sync_outbox ORDER BY id');

describe('what goes up: the allowlist', () => {
  const secret = 'SECRET-text-from-the-fixture';
  const pathText = '/home/sam/clients/northwind/repo';

  it('a session sends its fields, never its folder', () => {
    const p = sessionPayload({ project: pathText, id: 's1', kind: 'work', role: 'backend', feature: 'contact-form', lane: 'full', cwd: `${pathText}/.worktrees/x`, started_at: 'a', last_at: 'b', ended_at: null, ended_reason: null });
    assert.deepEqual(Object.keys(p).sort(), ['ended_at', 'ended_reason', 'feature', 'id', 'kind', 'lane', 'last_at', 'role', 'started_at']);
    assert.ok(!JSON.stringify(p).includes(pathText));
  });

  it('a feature sends its summary, never the agents\' notes', () => {
    const status = { title: 'Contact form', kind: 'feature', lane: 'full', size: 'small', stage: 'build', branch: 'feature/contact-form', agents: { backend: { status: 'working', at: 'x', note: secret } }, gates: {} };
    const p = featurePayload({ project: pathText, slug: 'contact-form', status_json: JSON.stringify(status), updated_at: '2026-12-22T10:00:00.000Z' });
    assert.deepEqual(Object.keys(p).sort(), ['kind', 'lane', 'size', 'slug', 'stage', 'title', 'updated_at']);
    assert.ok(!JSON.stringify(p).includes(secret) && !JSON.stringify(p).includes('feature/contact-form'));
  });

  it('an event sends only the data keys of its type', () => {
    const rows: [string, Record<string, unknown>, string[]][] = [
      ['message', { kind: 'question', to: 'backend', thread: 't1', text: secret, files: [pathText], ref: secret }, ['kind', 'thread', 'to']],
      ['handoff', { from: 'a', to: 'b', status: 'done', note: secret, files: [pathText] }, ['from', 'status', 'to']],
      ['heavy.taken', { kind: 'tests', auto: false, label: secret, command: `npm test ${secret}` }, ['auto', 'kind']],
      ['approval.decided', { id: 'ap-123456', kind: 'G1', decision: 'approved', note: secret, by: 'u-1' }, ['decision', 'id', 'kind']],
      ['guard.set', { guard: { extra: [secret] } }, []],
      ['some.new.type', { anything: secret }, []],
    ];
    for (const [type, data, keys] of rows) {
      const p = eventPayload({ id: 7, project: pathText, type, at: 'x', actor: 'backend', feature: null, session: null, data_json: JSON.stringify(data) });
      assert.deepEqual(Object.keys((p.data as Record<string, unknown>) ?? {}).sort(), keys, type);
      assert.ok(!JSON.stringify(p).includes(secret) && !JSON.stringify(p).includes(pathText), type);
    }
  });

  it('an approval sends its title (cut to 200), never the note or its data, except a budget\'s numbers', () => {
    const base = { id: 'ap-123456', title: 'x'.repeat(300), requested_by: 'deir', requested_at: 'x', status: 'approved', note: secret, feature: null, ref: null, source: 'cli', decided_by: 'local', decided_at: 'y' };
    const g1 = approvalPayload({ ...base, kind: 'G1', data_json: JSON.stringify({ files: [pathText], secret }) });
    assert.equal((g1.title as string).length, 200);
    assert.equal(g1.data, undefined);
    assert.ok(!JSON.stringify(g1).includes(secret));
    const budget = approvalPayload({ ...base, kind: 'budget', data_json: JSON.stringify({ scope: 'project', period: 'month', add_usd: 50, key: pathText, agent: secret }) });
    assert.deepEqual(budget.data, { add_usd: 50, scope: 'project', period: 'month' });
  });

  it('spend sends the numbers, never the transcript', () => {
    const p = spendPayload({ seq: 3, day: '2026-12-22', at: 'x', company: 'northwind', project: 'willow-studio', agent: 'backend', usd: 0.5, input_tokens: 10, output_tokens: 5, source: 'claude-code-transcript', session: 's1', transcript: pathText });
    assert.deepEqual(Object.keys(p).sort(), ['agent', 'at', 'day', 'input_tokens', 'output_tokens', 'seq', 'session', 'source', 'usd']);
  });

  it('the heavy lock sends its holder, since when and how many wait, never the command, branch, commit, machine or file', () => {
    const at = '2026-12-22T10:00:00.000Z';
    const since = '2026-12-22T09:58:00.000Z';
    const rec = { label: `feature/${secret}`, command: `npm test ${secret}`, branch: secret, sha: secret, host: secret, pid: 42, since, heartbeat_at: at, kind: 'tests' as const };
    const cases = [
      [{ ...rec, feature: 'contact-form', session: 's-1' }, { label: 'contact-form', session: 's-1', since }],
      [{ ...rec, session: pathText }, { label: 'session', session: null, since }],
      [rec, { label: 'terminal', session: null, since }],
      [{ ...rec, pid: -1, label: `repo lock: ${pathText}`, file: pathText }, { label: 'repo lock', session: null, since }],
      [{ ...rec, stale: 'its process ended' }, null],
      [null, null],
    ] as const;
    for (const [holder, sent] of cases) {
      const p = heavyPayload({ holder, waiting: [rec, rec] }, at);
      assert.deepEqual(p, { at, holder: sent, waiting: 2 });
      assert.ok(!JSON.stringify(p).includes(secret) && !JSON.stringify(p).includes(pathText));
    }
  });

  it('every event type Deir writes has an allowlist row', () => {
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, f.name);
        if (f.isDirectory() && f.name !== 'node_modules' && f.name !== 'dist') walk(p);
        else if (f.name.endsWith('.ts')) files.push(p);
      }
    };
    for (const d of ['packages/core/src', 'packages/cli/src', 'packages/adapters/src', 'apps/server/src']) walk(path.join(repo, d));
    const types = new Set<string>();
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/\.append\(\s*\{[\s\S]{0,40}?type:\s*'([a-z_.]+)'/g)) types.add(m[1]!);
    }
    assert.ok(types.has('message') && types.has('handoff') && types.size > 10, 'the scan finds the event types');
    assert.deepEqual([...types].filter((t) => !(t in EVENT_DATA_KEYS)).sort(), []);
  });
});

describe('a linked laptop syncing with its server', () => {
  let server: Sandbox;
  let laptop: Sandbox;
  let srv: TestServer;
  let owner = '';
  let sam = '';
  let dana = '';
  let root = '';
  let transport: TestTransport;
  let runner: SyncRunner;
  const cookieOf = (user: string) => ({ cookie: `deir_session=${createSession(user, server.deirHome).token}` });
  const serverDb = () => homeDb(server.deirHome);
  const ctx = () => loadContext(root, laptop.deirHome);

  before(async () => {
    server = sandbox();
    initProject(server);
    owner = createUser({ name: 'Northwind Owner', email: 'owner@example.com', password: 'a-long-password-1', workspaceOwner: true }, server.deirHome).id;
    sam = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1' }, server.deirHome).id;
    dana = createUser({ name: 'Dana Carter', email: 'dana@example.com', password: 'a-long-password-1' }, server.deirHome).id;
    setMember('northwind', sam, 'member', server.deirHome);
    setMember('northwind', owner, 'owner', server.deirHome);
    srv = await startTestServer(server.deirHome);
    // The laptop last: in-process core calls without a home use its DEIR_HOME, as the laptop's service does.
    laptop = sandbox();
    root = initProject(laptop);
  });
  after(async () => {
    runner?.stop();
    await srv.close();
    await srv.app.close();
    laptop.cleanup();
    server.cleanup();
  });

  it('writes nothing to the outbox while the laptop is not linked', () => {
    eventStore(root, laptop.deirHome).append({ type: 'feature.created', actor: 'chief-of-staff', data: { kind: 'feature' } });
    assert.deepEqual(outboxRows(laptop.deirHome), []);
  });

  it('after linking, a write by the CLI (service stopped) lands in the outbox in the same transaction', async () => {
    await linkLaptop({ serverUrl: srv.url, code: createLinkCode(sam, server.deirHome).code, deviceName: 'willow-studio-mbp', home: laptop.deirHome });
    const r = deir(laptop, ['feature', 'new', 'Contact form'], { cwd: root });
    assert.equal(r.status, 0, r.stderr);
    const kinds = outboxRows(laptop.deirHome).map((x) => x.kind);
    assert.ok(kinds.includes('feature') && kinds.includes('event'), kinds.join(','));
    // A write that is rolled back leaves no outbox row either.
    const before = outboxRows(laptop.deirHome).length;
    const db = homeDb(laptop.deirHome);
    assert.throws(() =>
      db.transaction(() => {
        db.run("INSERT INTO events (project, at, type) VALUES ('x', 'y', 'message')");
        throw new Error('rolled back');
      }),
    );
    assert.equal(outboxRows(laptop.deirHome).length, before);
  });

  it('pushes the history and new work to the server, which keeps it under org/id with the user and device', async () => {
    const c = ctx();
    eventStore(root, laptop.deirHome).append({ type: 'message', actor: 'backend', data: { kind: 'note', to: 'frontend', thread: 'contact-form', text: 'SECRET message text' } });
    request(c, { kind: 'G1', title: 'Approve scope: contact form', feature: 'contact-form', requested_by: 'chief-of-staff' });
    recordSpend(laptop.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'backend', usd: 0.25, input_tokens: 100, output_tokens: 20, source: 'claude-code-transcript' });
    transport = new TestTransport(new HttpSyncTransport(srv.url, () => linkToken(laptop.deirHome)));
    runner = new SyncRunner({ home: laptop.deirHome, transport, stream: false });
    const r = await runner.runOnce();
    assert.equal(r.outcome, 'ok');
    assert.ok(r.pushed > 0);
    assert.equal(outboxStatus(laptop.deirHome).pending, 0);
    const device = linkStatus(laptop.deirHome).device_id;
    const events = serverDb().all<{ project: string; type: string; user_id: string; device_id: string; data_json: string | null }>('SELECT * FROM events WHERE device_id IS NOT NULL ORDER BY origin_seq');
    assert.ok(events.length >= 3);
    assert.ok(events.every((e) => e.project === 'northwind/willow-studio' && e.user_id === sam && e.device_id === device));
    // The history from before the link went up too.
    assert.ok(events.some((e) => e.type === 'feature.created'));
    const dump = JSON.stringify(serverDb().all('SELECT * FROM events')) + JSON.stringify(serverDb().all('SELECT * FROM approvals')) + JSON.stringify(serverDb().all('SELECT * FROM work_sessions'));
    assert.ok(!dump.includes('SECRET message text'));
    assert.ok(!dump.includes(laptop.dir.replace(/\\/g, '/').toLowerCase()) && !dump.includes(laptop.dir), 'no local path reaches the server');
    assert.equal(serverDb().get<{ n: number }>("SELECT COUNT(*) AS n FROM ledger_entries WHERE company = 'northwind' AND device_id IS NOT NULL")?.n, 1);
    assert.equal(serverDb().get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE project = 'northwind/willow-studio'")?.n, 1);
  });

  it('the same batch sent twice: the second answers duplicate for all', async () => {
    const t = new HttpSyncTransport(srv.url, () => linkToken(laptop.deirHome));
    const device = linkStatus(laptop.deirHome).device_id!;
    homeDb(laptop.deirHome).run("UPDATE sync_outbox SET status = 'pending'");
    const batch = nextBatch(laptop.deirHome, device, new ProjectMatcher([NW], laptop.deirHome));
    assert.ok(batch.items.length > 3);
    const again = await t.push(batch.items);
    assert.deepEqual([...new Set(again.map((r) => r.status))], ['duplicate']);
    homeDb(laptop.deirHome).run("UPDATE sync_outbox SET status = 'sent'");
  });

  it('an older session version does not overwrite a newer one', async () => {
    const t = new HttpSyncTransport(srv.url, () => linkToken(laptop.deirHome));
    const device = linkStatus(laptop.deirHome).device_id!;
    const item = (last_at: string, ended_at: string | null): PushItem => ({
      key: `${device}:session:northwind/willow-studio/s-1`, kind: 'session', project: NW,
      payload: { id: 's-1', kind: 'work', role: 'backend', feature: 'contact-form', lane: 'full', started_at: '2026-12-22T09:00:00.000Z', last_at, ended_at, ended_reason: ended_at ? 'merged' : null },
    });
    assert.equal((await t.push([item('2026-12-22T11:00:00.000Z', '2026-12-22T11:00:00.000Z')]))[0]!.status, 'applied');
    assert.equal((await t.push([item('2026-12-22T10:00:00.000Z', null)]))[0]!.status, 'duplicate');
    const row = serverDb().get<{ last_at: string; ended_at: string | null; cwd: string }>("SELECT last_at, ended_at, cwd FROM work_sessions WHERE project = 'northwind/willow-studio' AND id = 's-1'");
    assert.deepEqual({ ...row }, { last_at: '2026-12-22T11:00:00.000Z', ended_at: '2026-12-22T11:00:00.000Z', cwd: '' });
  });

  it('a push for a project the user is not in is rejected: project_not_shared; a bad item is rejected alone', async () => {
    const t = new HttpSyncTransport(srv.url, () => linkToken(laptop.deirHome));
    const device = linkStatus(laptop.deirHome).device_id!;
    const ev = (seq: number, project: SyncProject, extra: Record<string, unknown> = {}): PushItem => ({
      key: `${device}:event:${seq}`, kind: 'event', project, payload: { seq, type: 'handoff', at: '2026-12-22T10:00:00.000Z', actor: 'backend', feature: null, session: null, ...extra },
    });
    const results = await t.push([ev(900001, { org: 'contoso', id: 'willow-studio' }), ev(900002, NW, { cwd: '/home/sam' }), { ...ev(900003, NW), key: 'dev-someone-else:event:900003' }, ev(900004, NW)]);
    assert.deepEqual(results.map((r) => [r.status, r.code]), [['rejected', 'project_not_shared'], ['rejected', 'payload_invalid'], ['rejected', 'key_invalid'], ['applied', undefined]]);
  });

  it('a batch over 500 items or over 1 MB is refused as a whole', async () => {
    const token = linkToken(laptop.deirHome)!;
    const post = (body: string) => fetch(`${srv.url}/api/sync/push`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body });
    const many = await post(JSON.stringify({ items: Array.from({ length: 501 }, () => ({})) }));
    assert.equal(many.status, 400);
    assert.equal(((await many.json()) as { error: { code: string } }).error.code, 'batch_too_large');
    const big = await post(JSON.stringify({ items: [{ pad: 'x'.repeat(1_100_000) }] }));
    assert.equal(big.status, 413);
  });

  it('on the server, a member sees only their projects\' synced rows; the owner sees all', async () => {
    const list = async (user: string) => ((await (await fetch(`${srv.url}/api/approvals`, { headers: cookieOf(user) })).json()) as { id: string; project: string; canDecide: boolean }[]).filter((a) => a.project === 'willow-studio');
    assert.equal((await list(sam)).length, 1);
    assert.equal((await list(sam))[0]!.canDecide, false, 'a member does not decide on the server');
    assert.equal((await list(owner)).length, 1);
    assert.equal((await list(owner))[0]!.canDecide, true);
    assert.deepEqual(await list(dana), []);
  });

  it('a decision on the server reaches the laptop, and isApproved turns true there', async () => {
    const a = request(ctx(), { kind: 'G2', title: 'Approve the plan', feature: 'contact-form', requested_by: 'architect' });
    await runner.runOnce();
    const res = await fetch(`${srv.url}/api/approvals/${a.id}/decide`, { method: 'POST', headers: { ...cookieOf(owner), origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }) });
    assert.equal(res.status, 200);
    assert.equal(isApproved(root, 'G2', 'contact-form'), false);
    const r = await runner.runOnce();
    assert.equal(r.pulled, 1);
    assert.equal(isApproved(root, 'G2', 'contact-form'), true);
    const local = getApproval(root, a.id)!;
    assert.deepEqual([local.status, local.source, local.decided_by], ['approved', 'server', 'Northwind Owner']);
    // Applying the same item again is a no-op.
    const item: DownItem = { seq: 1, kind: 'approval.decided', project: NW, payload: { approval_id: a.id, decision: 'approved', decided_by: 'Northwind Owner', decided_at: 'x' } };
    assert.equal(applyDownItem(item, laptop.deirHome), 'same');
    // The second decider on the server gets its own code.
    const again = await fetch(`${srv.url}/api/approvals/${a.id}/decide`, { method: 'POST', headers: { ...cookieOf(owner), origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'reject' }) });
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as { error: { code: string } }).error.code, 'approval_already_decided');
  });

  it('with the service running, the stream brings a server decision within moments', async () => {
    const live = new SyncRunner({ home: laptop.deirHome, transport }).start();
    try {
      const a = request(ctx(), { kind: 'G1', title: 'Approve scope: newsletter', feature: 'newsletter', requested_by: 'chief-of-staff' });
      live.kick();
      const until = async (ok: () => boolean) => {
        for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
        assert.ok(ok());
      };
      await until(() => !!serverDb().get('SELECT 1 AS x FROM approvals WHERE id = ?', a.id));
      const res = await fetch(`${srv.url}/api/approvals/${a.id}/decide`, { method: 'POST', headers: { ...cookieOf(owner), origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'reject' }) });
      assert.equal(res.status, 200);
      await until(() => getApproval(root, a.id)?.status === 'rejected');
    } finally {
      live.stop();
    }
  });

  it('decided differently on the laptop and on the server: the laptop\'s stays, both are kept, the decider is told', async () => {
    const a = request(ctx(), { kind: 'other', title: 'Use the staging database', requested_by: 'backend' });
    await runner.runOnce();
    // Offline, the laptop rejects; meanwhile the owner approves on the server.
    decide(ctx(), a.id, 'rejected', 'cli');
    const res = await fetch(`${srv.url}/api/approvals/${a.id}/decide`, { method: 'POST', headers: { ...cookieOf(owner), origin: srv.url, 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }) });
    assert.equal(res.status, 200);
    await runner.runOnce();
    assert.equal(getApproval(root, a.id)!.status, 'rejected', 'the laptop keeps its decision');
    const row = serverDb().get<{ status: string; server_decision_json: string }>('SELECT status, server_decision_json FROM approvals WHERE id = ?', a.id)!;
    assert.equal(row.status, 'rejected');
    assert.equal((JSON.parse(row.server_decision_json) as { status: string }).status, 'approved');
    const audit = serverDb().all<{ action: string }>("SELECT action FROM sync_audit WHERE target_id LIKE ? ORDER BY id", `%${a.id}`).map((x) => x.action);
    assert.deepEqual(audit, ['approval.decided_on_server', 'approval.overridden']);
    const notices = (await (await fetch(`${srv.url}/api/notices`, { headers: cookieOf(owner) })).json()) as { kind: string; detail: { laptop: { device: string } } }[];
    const n = notices.find((x) => x.kind === 'approval.overridden');
    assert.equal(n?.detail.laptop.device, 'willow-studio-mbp');
  });

  it('a decision made on the laptop closes the approval on the server', async () => {
    const a = request(ctx(), { kind: 'other', title: 'Rename the contact page', requested_by: 'frontend' });
    await runner.runOnce();
    decide(ctx(), a.id, 'approved', 'chat');
    await runner.runOnce();
    assert.equal(serverDb().get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', a.id)!.status, 'approved');
  });

  it('server down for a while: backoff steps, then everything goes up in order with nothing lost', async () => {
    const r = new SyncRunner({ home: laptop.deirHome, transport, stream: false, random: () => 0.5 });
    for (let i = 0; i < 5; i++) eventStore(root, laptop.deirHome).append({ type: 'handoff', actor: 'backend', data: { from: 'backend', to: 'qa', status: 'done', note: `step ${i}` } });
    transport.failNext = 10;
    const delays: number[] = [];
    for (let i = 0; i < 10; i++) {
      const c = await r.runOnce();
      assert.equal(c.outcome, 'retry');
      delays.push(c.delayMs);
    }
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000, 64000, 128000, 256000, BACKOFF_MAX_MS]);
    assert.equal(outboxStatus(laptop.deirHome).pending, 5, 'nothing was dropped');
    assert.equal((await r.runOnce()).outcome, 'ok');
    assert.equal(outboxStatus(laptop.deirHome).pending, 0);
    const seqs = serverDb().all<{ origin_seq: number }>("SELECT origin_seq FROM events WHERE device_id IS NOT NULL AND type = 'handoff' AND origin_seq < 900000 ORDER BY id").map((x) => x.origin_seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'in order');
    assert.equal(seqs.length, 5);
  });

  it('a dropped stream reconnects with Last-Event-ID and gets the missed items only', async () => {
    const token = linkToken(laptop.deirHome)!;
    const device = linkStatus(laptop.deirHome).device_id!;
    const at = new Date().toISOString();
    for (const id of ['ap-aaaaaa', 'ap-bbbbbb', 'ap-cccccc']) {
      serverDb().run('INSERT INTO sync_down (device_id, kind, project_json, payload_json, created_at) VALUES (?, ?, ?, ?, ?)', device, 'approval.decided', JSON.stringify(NW), JSON.stringify({ approval_id: id, decision: 'approved', decided_by: 'Northwind Owner', decided_at: at }), at);
    }
    const seqs = serverDb().all<{ seq: number }>('SELECT seq FROM sync_down WHERE device_id = ? ORDER BY seq', device).map((x) => x.seq);
    const ac = new AbortController();
    const res = await fetch(`${srv.url}/api/sync/stream`, { headers: { authorization: `Bearer ${token}`, 'last-event-id': String(seqs[seqs.length - 3]) }, signal: ac.signal });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    let text = '';
    while ((text.match(/event: item/g) ?? []).length < 2) text += new TextDecoder().decode((await reader.read()).value);
    ac.abort();
    assert.deepEqual([...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1])), seqs.slice(-2));
    assert.ok(!text.includes('ap-aaaaaa'));
    // A pull from the stream's cursor: the same two, and the cursor acknowledges the first.
    const pulled = (await (await fetch(`${srv.url}/api/sync/pull?cursor=${seqs[seqs.length - 3]}&limit=10`, { headers: { authorization: `Bearer ${token}` } })).json()) as { items: { seq: number }[] };
    assert.deepEqual(pulled.items.map((x) => x.seq), seqs.slice(-2));
    assert.equal(serverDb().get('SELECT 1 AS x FROM sync_down WHERE seq = ?', seqs[seqs.length - 3]!), undefined, 'acknowledged rows are deleted');
    // The runner applies them (approvals this laptop does not have are skipped, not stuck).
    await runner.runOnce();
    const left = (await (await fetch(`${srv.url}/api/sync/pull?cursor=${seqs[seqs.length - 1]}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { items: unknown[]; next_cursor: unknown };
    assert.deepEqual(left, { items: [], next_cursor: null });
  });

  it('the laptop\'s Settings shows the sync status, without the token', async () => {
    const office = await createServerApp({ home: laptop.deirHome, token: 'sync-status-token-0123456789' });
    const s = http.createServer(office.handler);
    await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/sync/status`, { headers: { 'x-deir-token': 'sync-status-token-0123456789' } });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(!text.includes('deir_dt_'));
      const body = JSON.parse(text) as { linked: boolean; state: string; outbox: { pending: number; rejected: unknown[] }; last_push_at?: string };
      assert.equal(body.linked, true);
      assert.equal(body.outbox.pending, 0);
      assert.ok(body.last_push_at);
    } finally {
      await new Promise<void>((done) => {
        s.close(() => done());
        s.closeAllConnections();
      });
      await office.close();
    }
  });

  it('a project set to "do not sync" holds its rows until it is turned back on', async () => {
    setProjectSync(NW, false, laptop.deirHome);
    eventStore(root, laptop.deirHome).append({ type: 'gate.result', actor: 'qa', data: { gate: 'dod', ok: true, missing: [] } });
    const r = new SyncRunner({ home: laptop.deirHome, transport, stream: false });
    await r.runOnce();
    assert.equal(outboxStatus(laptop.deirHome).held, 1);
    setProjectSync(NW, true, laptop.deirHome);
    await r.runOnce();
    assert.deepEqual([outboxStatus(laptop.deirHome).held, outboxStatus(laptop.deirHome).pending], [0, 0]);
  });

  it('old sent rows and acknowledged down rows are cleaned up', () => {
    const sent = outboxStatus(laptop.deirHome).sent;
    assert.ok(sent > 0);
    assert.equal(pruneOutbox(laptop.deirHome, Date.now() + 6 * 86400_000), 0, 'kept for 7 days');
    assert.equal(pruneOutbox(laptop.deirHome, Date.now() + 8 * 86400_000), sent);
    assert.equal(outboxStatus(laptop.deirHome).sent, 0);
    cleanDown(serverDb());
    assert.equal(serverDb().get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_down')?.n, 0);
  });

  it('a relink to the same server sends nothing twice; a revoked device stops the runner', async () => {
    const before = serverDb().get<{ n: number }>('SELECT COUNT(*) AS n FROM events WHERE device_id IS NOT NULL')!.n;
    await unlinkLaptop({ home: laptop.deirHome });
    eventStore(root, laptop.deirHome).append({ type: 'handoff', actor: 'qa', data: { from: 'qa', to: 'human', status: 'done' } });
    await linkLaptop({ serverUrl: srv.url, code: createLinkCode(sam, server.deirHome).code, deviceName: 'willow-studio-mbp', home: laptop.deirHome });
    const fresh = new SyncRunner({ home: laptop.deirHome, transport: new HttpSyncTransport(srv.url, () => linkToken(laptop.deirHome)), stream: false });
    assert.equal((await fresh.runOnce()).outcome, 'ok');
    const afterRelink = serverDb().get<{ n: number }>('SELECT COUNT(*) AS n FROM events WHERE device_id IS NOT NULL')!.n;
    assert.equal(afterRelink, before + 1, 'only the event written while unlinked went up');
    revokeDevice(linkStatus(laptop.deirHome).device_id!, sam, server.deirHome);
    eventStore(root, laptop.deirHome).append({ type: 'handoff', actor: 'qa', data: { from: 'qa', to: 'human', status: 'done' } });
    assert.equal((await fresh.runOnce()).outcome, 'stopped');
    assert.equal(linkStatus(laptop.deirHome).state, 'revoked');
    assert.equal(outboxStatus(laptop.deirHome).pending, 1, 'the outbox is kept');
  });
});

describe('the first link sends the old history in batches of 500', () => {
  let server: Sandbox;
  let laptop: Sandbox;
  let srv: TestServer;
  before(async () => {
    server = sandbox();
    initProject(server);
    const sam = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1' }, server.deirHome).id;
    setMember('northwind', sam, 'member', server.deirHome);
    srv = await startTestServer(server.deirHome);
    laptop = sandbox();
    const root = initProject(laptop);
    const db = homeDb(laptop.deirHome);
    const events = eventStore(root, laptop.deirHome);
    db.transaction(() => {
      for (let i = 0; i < 1200; i++) events.append({ type: 'handoff', actor: 'backend', data: { from: 'backend', to: 'qa', status: 'done' } });
    });
    await linkLaptop({ serverUrl: srv.url, code: createLinkCode(sam, server.deirHome).code, home: laptop.deirHome });
  });
  after(async () => {
    await srv.close();
    await srv.app.close();
    laptop.cleanup();
    server.cleanup();
  });

  it('goes up in order, 500 at a time', async () => {
    const t = new TestTransport(new HttpSyncTransport(srv.url, () => linkToken(laptop.deirHome)));
    const r = await new SyncRunner({ home: laptop.deirHome, transport: t, stream: false }).runOnce();
    assert.equal(r.outcome, 'ok');
    assert.equal(t.pushes.length, 4);
    assert.deepEqual(t.pushes.slice(0, 3), [1, 500, 500], 'the heavy lock, then the history');
    assert.ok(t.pushes[3]! >= 200);
    const n = homeDb(server.deirHome).get<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE device_id IS NOT NULL AND type = 'handoff'")!.n;
    assert.equal(n, 1200);
  });
});
