// Two laptops and one server, end to end, each with its own HOME and DEIR_HOME, on loopback ports 4650-4699.
// The server (server mode, in this process, so it can be stopped and started again quickly) has the owner and
// Sam Carter in Northwind; laptop A belongs to the owner, laptop B to Sam, both with the same Willow Studio
// project. Each laptop runs a real "deir office" process, whose sync runs on its own once linked: the test
// only writes on a laptop or acts on the server, and waits for the other side to see it.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  closeHomeDbs, createSession, createUser, decide, eventStore, getApproval, homeDb, linkLaptop, linkStatus, loadContext, outboxStatus, recordSpend,
  request, requestApproval, setMember, type Approval,
} from '@deir/core';
import { createServerApp, ONLINE_WINDOW_MS, syncState, type ServerApp } from '@deir/server';
import { tablesOf } from './databases.js';
import { CLI, deir, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const PROJECT = 'northwind/willow-studio';
const SECRET_PROMPT = 'PROMPT-marker-please-refactor-the-billing-code';
const SECRET_TEXT = 'MESSAGE-marker-the-staging-password-is-elsewhere';
const SECRET_CODE = 'CODE-marker-function-chargeCard';
const SECRET_DATA = 'DATA-marker-approval-detail';

/** A free port in 4650-4699, not one handed out already in this file. */
const taken = new Set<number>();
async function freePort(): Promise<number> {
  for (let p = 4650; p <= 4699; p++) {
    if (taken.has(p)) continue;
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)));
    });
    if (ok) {
      taken.add(p);
      return p;
    }
  }
  throw new Error('no free port in 4650-4699');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `ok` holds (polling), or fails with `what`. */
async function until(what: string | (() => string), ok: () => boolean | Promise<boolean>, ms = 25_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() > end) assert.fail(`timed out waiting: ${typeof what === 'string' ? what : what()}`);
    await sleep(100);
  }
}

/** Runs `fn` with DEIR_HOME pointing at this machine (core calls that read the home from the environment). */
function on<T>(sb: Sandbox, fn: () => T): T {
  const prev = process.env.DEIR_HOME;
  process.env.DEIR_HOME = sb.deirHome;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.DEIR_HOME;
    else process.env.DEIR_HOME = prev;
  }
}

/** The server: the server-mode app on a fixed port, so the laptops find it again after a restart. */
class Server {
  app: ServerApp | undefined;
  http: http.Server | undefined;
  constructor(readonly sb: Sandbox, readonly port: number) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    this.app = await createServerApp({ home: this.sb.deirHome, mode: 'server' });
    const server = http.createServer(this.app.handler);
    this.http = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, '127.0.0.1', resolve);
    });
  }

  async stop(): Promise<void> {
    const server = this.http;
    this.http = undefined;
    if (server) {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    }
    await this.app?.close();
    this.app = undefined;
  }
}

/** A laptop's "deir office", as a child process. */
class Office {
  child: ChildProcess | undefined;
  log = '';
  constructor(readonly sb: Sandbox, readonly port: number) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    const child = spawn(process.execPath, [CLI, 'office', '--port', String(this.port), '--no-open'], {
      cwd: this.sb.home, env: this.sb.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    this.child = child;
    child.stdout!.on('data', (d: Buffer) => (this.log += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (this.log += d.toString()));
    await until(() => `the office on ${this.port} to answer (log: ${this.log})`, async () => {
      if (child.exitCode !== null) assert.fail(`the office on ${this.port} exited: ${this.log}`);
      try {
        return (await fetch(`${this.url}/api/health`)).ok;
      } catch {
        return false;
      }
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), 5_000);
    await exited;
    clearTimeout(force);
  }
}

describe('two laptops and one server', () => {
  let server: Sandbox;
  let a: Sandbox;
  let b: Sandbox;
  let srv: Server;
  let officeA: Office;
  let officeB: Office;
  let rootA = '';
  let rootB = '';
  let owner = '';
  let sam = '';
  let deviceA = '';
  let deviceB = '';
  const db = () => homeDb(server.deirHome);
  const cookieOf = (user: string) => `deir_session=${createSession(user, server.deirHome).token}`;
  const api = (user: string, route: string, init: RequestInit = {}) =>
    fetch(`${srv.url}${route}`, { ...init, headers: { cookie: cookieOf(user), origin: srv.url, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  const decideOnServer = (id: string, decision: 'approve' | 'reject') => api(owner, `/api/approvals/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision }) });
  const serverApproval = (id: string) => db().get<{ status: string; device_id: string; server_decision_json: string | null }>('SELECT status, device_id, server_decision_json FROM approvals WHERE project = ? AND id = ?', PROJECT, id);
  const localApproval = (sb: Sandbox, root: string, id: string): Approval | undefined => on(sb, () => getApproval(root, id));
  const ask = (sb: Sandbox, root: string, title: string): Approval => on(sb, () => request(loadContext(root, sb.deirHome), { kind: 'other', title, ref: title.toLowerCase().replace(/[^a-z]+/g, '-'), requested_by: 'backend' }));
  const lastEventId = (sb: Sandbox) => homeDb(sb.deirHome).get<{ id: number }>('SELECT MAX(id) AS id FROM events')!.id;
  const online = async (user: string) => ((await (await api(user, '/api/devices/online')).json()) as { devices: { id: string; mine: boolean; online: boolean }[] }).devices;

  before(async () => {
    server = sandbox();
    initProject(server);
    owner = createUser({ name: 'Northwind Owner', email: 'owner@example.com', password: 'a-long-password-1', workspaceOwner: true }, server.deirHome).id;
    sam = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1' }, server.deirHome).id;
    setMember('northwind', owner, 'owner', server.deirHome);
    setMember('northwind', sam, 'member', server.deirHome);
    srv = new Server(server, await freePort());
    await srv.start();
    a = sandbox();
    rootA = initProject(a);
    b = sandbox();
    rootB = initProject(b);
    officeA = new Office(a, await freePort());
    officeB = new Office(b, await freePort());
  });

  after(async () => {
    await Promise.all([officeA?.stop(), officeB?.stop(), srv?.stop()]);
    closeHomeDbs();
    for (const sb of [b, a, server]) sb?.cleanup();
  });

  it('links both laptops with one-time codes made on the server; each office starts syncing', async () => {
    const codeFor = async (user: string) => {
      const res = await api(user, '/api/devices/link-codes', { method: 'POST' });
      assert.equal(res.status, 201);
      return ((await res.json()) as { code: string }).code;
    };
    deviceA = (await linkLaptop({ serverUrl: srv.url, code: await codeFor(owner), deviceName: 'owner-laptop', home: a.deirHome })).device_id!;
    deviceB = (await linkLaptop({ serverUrl: srv.url, code: await codeFor(sam), deviceName: 'sam-laptop', home: b.deirHome })).device_id!;
    assert.notEqual(deviceA, deviceB);
    await Promise.all([officeA.start(), officeB.start()]);
    await until('both laptops heard from', () => db().all('SELECT id FROM devices WHERE last_seen_at IS NOT NULL AND revoked_at IS NULL').length === 2);
  });

  it('(1) a session, a feature, an approval, events and spend on laptop A reach the server, as metadata only', async () => {
    writeFiles(rootA, { 'app/Billing.php': `<?php // ${SECRET_CODE}\n` });
    assert.equal(hook(a, 'session-start', { session_id: 'owner-session-1' }, rootA).status, 0);
    assert.equal(hook(a, 'user-prompt-submit', { session_id: 'owner-session-1', prompt: SECRET_PROMPT }, rootA).status, 0);
    const f = deir(a, ['feature', 'new', 'Contact form'], { cwd: rootA });
    assert.equal(f.status, 0, f.stderr);
    eventStore(rootA, a.deirHome).append({ type: 'message', actor: 'backend', data: { kind: 'note', to: 'frontend', thread: 'contact-form', text: SECRET_TEXT, files: [path.join(rootA, 'app', 'Billing.php')] } });
    const ap = on(a, () => request(loadContext(rootA, a.deirHome), { kind: 'G1', title: 'Approve scope: contact form', feature: 'contact-form', requested_by: 'chief-of-staff', data: { detail: SECRET_DATA, file: rootA } }));
    recordSpend(a.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'backend', usd: 0.4, input_tokens: 120, output_tokens: 30, source: 'claude-code-transcript', session: 'owner-session-1' });
    // Laptop B writes too: its rows carry Sam and B's device.
    eventStore(rootB, b.deirHome).append({ type: 'handoff', actor: 'frontend', data: { from: 'frontend', to: 'qa', status: 'done' } });

    await until('A\'s rows on the server', () =>
      !!db().get('SELECT 1 AS x FROM work_sessions WHERE project = ? AND id = ? AND device_id = ?', PROJECT, 'owner-session-1', deviceA) &&
      !!db().get('SELECT 1 AS x FROM features WHERE project = ? AND slug = ?', PROJECT, 'contact-form') &&
      !!serverApproval(ap.id) &&
      !!db().get("SELECT 1 AS x FROM events WHERE project = ? AND type = 'message' AND device_id = ?", PROJECT, deviceA) &&
      !!db().get("SELECT 1 AS x FROM ledger_entries WHERE company = 'northwind' AND device_id = ?", deviceA));
    await until('B\'s event on the server', () => !!db().get("SELECT 1 AS x FROM events WHERE type = 'handoff' AND device_id = ? AND user_id = ?", deviceB, sam));
    assert.equal(db().get<{ user_id: string }>('SELECT user_id FROM work_sessions WHERE project = ? AND id = ?', PROJECT, 'owner-session-1')!.user_id, owner);

    // Every value in every table of the server's database: no code, no prompt, no message text, no local path.
    const values: string[] = [];
    for (const name of tablesOf(db())) {
      for (const row of db().all(`SELECT * FROM ${name}`)) for (const v of Object.values(row)) if (typeof v === 'string') values.push(v);
    }
    const dump = values.join('\n');
    for (const marker of [SECRET_CODE, SECRET_PROMPT, SECRET_TEXT, SECRET_DATA]) assert.ok(!dump.includes(marker), `${marker} reached the server`);
    for (const dir of [a.dir, b.dir]) {
      for (const form of [dir, dir.replace(/\\/g, '/'), dir.replace(/\\/g, '\\\\'), dir.replace(/\\/g, '/').toLowerCase()]) assert.ok(!dump.includes(form), `a laptop path reached the server: ${form}`);
    }
  });

  it('(2a, 2b) an approval decided on the server comes down to the laptop; one decided on the laptop closes on the server', async () => {
    const ap = ask(a, rootA, 'Use the shared staging database');
    await until('the request on the server', () => serverApproval(ap.id)?.status === 'pending');
    assert.equal((await decideOnServer(ap.id, 'approve')).status, 200);
    await until('the decision on laptop A', () => localApproval(a, rootA, ap.id)?.status === 'approved');
    const local = localApproval(a, rootA, ap.id)!;
    assert.deepEqual([local.source, local.decided_by], ['server', 'Northwind Owner']);

    const mine = ask(a, rootA, 'Rename the contact page');
    await until('the request on the server', () => serverApproval(mine.id)?.status === 'pending');
    on(a, () => decide(loadContext(rootA, a.deirHome), mine.id, 'rejected', 'cli'));
    await until('the decision on the server', () => serverApproval(mine.id)?.status === 'rejected');

    const sizes = on(a, () => requestApproval(rootA, { kind: 'other', ref: 'existing-site', title: 'This site exists', requested_by: 'chief-of-staff' }));
    for (const said of ['approved', 'rejected'] as const) {
      on(a, () => decide(loadContext(rootA, a.deirHome), sizes.id, said, 'cli'));
      await until(`${said} on the server too`, () => serverApproval(sizes.id)?.status === said);
    }
  });

  it('(3a) server down: laptop A keeps working and catches up when it is back, nothing lost or doubled', async () => {
    await srv.stop();
    const events = eventStore(rootA, a.deirHome);
    for (let i = 0; i < 5; i++) events.append({ type: 'handoff', actor: 'backend', data: { from: 'backend', to: 'qa', status: 'done', note: `offline step ${i}` } });
    recordSpend(a.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'qa', usd: 0.1, input_tokens: 10, output_tokens: 5, source: 'claude-code-transcript' });
    const ap = ask(a, rootA, 'Ship the contact form');
    await until('A notices the server is down', () => syncState(a.deirHome).state === 'retrying');
    assert.ok(outboxStatus(a.deirHome).pending >= 7, 'the changes wait in the outbox');
    await srv.start();
    await until('A caught up', () => outboxStatus(a.deirHome).pending === 0 && serverApproval(ap.id)?.status === 'pending');
    const localSeqs = homeDb(a.deirHome).all<{ id: number }>('SELECT id FROM events ORDER BY id').map((x) => x.id);
    const serverSeqs = db().all<{ origin_seq: number }>('SELECT origin_seq FROM events WHERE device_id = ? ORDER BY origin_seq', deviceA).map((x) => x.origin_seq);
    assert.deepEqual(serverSeqs, localSeqs, 'every event of A once, none missing');
    const spend = db().all<{ origin_seq: number }>('SELECT origin_seq FROM ledger_entries WHERE device_id = ? ORDER BY origin_seq', deviceA);
    assert.equal(spend.length, 2);
    assert.equal(new Set(spend.map((x) => x.origin_seq)).size, 2);
  });

  it('(3b, 2c, 5) laptop B offline: its dot goes grey; a server decision waits for it; one it decided too keeps B\'s answer', async () => {
    const ap = ask(b, rootB, 'Add a contact page test');
    const both = ask(b, rootB, 'Send the newsletter today');
    await until('B\'s requests on the server', () => serverApproval(ap.id)?.device_id === deviceB && serverApproval(both.id)?.device_id === deviceB);
    const dot = async (user: string, id: string) => (await online(user)).find((d) => d.id === id);
    assert.deepEqual([(await dot(owner, deviceB))?.online, (await dot(owner, deviceB))?.mine], [true, false]);
    await officeB.stop();
    // B has been silent for longer than the window (its last contact is moved back, rather than waiting).
    db().run('UPDATE devices SET last_seen_at = ? WHERE id = ?', new Date(Date.now() - ONLINE_WINDOW_MS - 5_000).toISOString(), deviceB);
    assert.equal((await dot(owner, deviceB))?.online, false);
    assert.equal((await dot(owner, deviceA))?.online, true);
    assert.equal((await dot(owner, deviceA))?.mine, true);
    assert.deepEqual((await online(sam)).map((d) => [d.id, d.mine]), [[deviceB, true]], 'Sam sees only Sam\'s laptop');

    assert.equal((await decideOnServer(ap.id, 'approve')).status, 200);
    assert.equal((await decideOnServer(both.id, 'approve')).status, 200);
    assert.equal(db().all('SELECT 1 AS x FROM sync_down WHERE device_id = ?', deviceB).length, 2, 'queued for B');
    // Meanwhile, offline, B rejects the second one itself.
    on(b, () => decide(loadContext(rootB, b.deirHome), both.id, 'rejected', 'cli'));
    assert.equal(localApproval(b, rootB, ap.id)!.status, 'pending');
    await officeB.start();
    await until('the decision on laptop B', () => localApproval(b, rootB, ap.id)?.status === 'approved');
    assert.equal(localApproval(b, rootB, ap.id)!.source, 'server');
    // Decided on both sides: the laptop's answer stands, on B and on the server, which keeps its own as well.
    await until('B\'s answer on the server', () => serverApproval(both.id)?.status === 'rejected');
    assert.equal(localApproval(b, rootB, both.id)!.status, 'rejected');
    assert.equal((JSON.parse(serverApproval(both.id)!.server_decision_json!) as { status: string }).status, 'approved');
    const audit = db().all<{ action: string }>('SELECT action FROM sync_audit WHERE target_id = ? ORDER BY id', `${PROJECT}/${both.id}`).map((x) => x.action);
    assert.deepEqual(audit, ['approval.decided_on_server', 'approval.overridden']);
    await until('B\'s dot green again', async () => (await dot(owner, deviceB))?.online === true);
  });

  it('(4) B revoked on the server: B stops, keeps its changes, and A goes on', async () => {
    const res = await api(owner, `/api/devices/${deviceB}`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    eventStore(rootB, b.deirHome).append({ type: 'handoff', actor: 'qa', data: { from: 'qa', to: 'human', status: 'done' } });
    const last = lastEventId(b);
    await until('B sees it was revoked', () => linkStatus(b.deirHome).state === 'revoked');
    assert.equal(db().get('SELECT 1 AS x FROM events WHERE device_id = ? AND origin_seq = ?', deviceB, last), undefined);
    assert.ok(outboxStatus(b.deirHome).pending >= 1, 'B keeps what it could not send');
    assert.equal((await online(owner)).some((d) => d.id === deviceB), false, 'a revoked laptop has no dot');
    eventStore(rootA, a.deirHome).append({ type: 'handoff', actor: 'qa', data: { from: 'qa', to: 'human', status: 'done' } });
    const more = lastEventId(a);
    await until('A still syncs', () => !!db().get('SELECT 1 AS x FROM events WHERE device_id = ? AND origin_seq = ?', deviceA, more));
  });
});
