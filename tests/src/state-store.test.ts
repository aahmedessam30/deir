// Runtime state in SQLite: each store imports its old file once (and moves it aside), the CLI's processes and
// this one write the same DEIR_HOME/deir.db, and the agents' tools cannot touch the database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { authenticate, listMembers, sessionUser, readPreferences, writePreferences, readProposals, readLedger, recordSpend, activeFeature, appendDecision, listFeatures, listReleases, loadFeature, loadRelease, listSessions, listWorktrees, checkCommand, decideToolCall, eventStore, homeDb, listApprovals, listImports, projectKey, requestApproval } from '@deir/core';
import { deir, git, initProject, sandbox, type Sandbox } from './helpers.js';

describe('state in SQLite: events', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'events-import', ['--no-githooks']);
  });
  after(() => sb.cleanup());

  it('imports the old events.jsonl once, keeps its order, and moves it aside', () => {
    const before = eventStore(repo).list().length;
    const old = path.join(repo, '.deir', 'events.jsonl');
    fs.writeFileSync(old, [
      JSON.stringify({ at: '2026-01-01T10:00:00.000Z', type: 'feature.created', actor: 'chief-of-staff', feature: 'contact-form', data: { title: 'Contact form' } }),
      '{ a torn line',
      JSON.stringify({ at: '2026-01-01T10:05:00.000Z', type: 'handoff', feature: 'contact-form', data: { from: 'isis', to: 'imhotep' } }),
    ].join('\n') + '\n');
    // A new store for the project is what triggers the import (here, in a new process).
    const r = deir(sb, ['feature', 'new', 'Pricing page'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(old), false, 'the old file is moved');
    const moved = fs.readdirSync(path.join(repo, '.deir')).filter((n) => n.startsWith('events.jsonl.migrated-'));
    assert.equal(moved.length, 1);
    const list = eventStore(repo).list({ feature: 'contact-form' });
    assert.deepEqual(list.map((e) => e.type), ['feature.created', 'handoff']);
    assert.equal(list[1]?.data?.to, 'imhotep');
    const rec = listImports(homeDb(sb.deirHome)).find((i) => i.store === 'events' && i.scope === projectKey(repo));
    assert.equal(rec?.rows, 2);
    // Never twice: a file that shows up again is not read.
    fs.writeFileSync(old, JSON.stringify({ at: '2026-01-02T00:00:00.000Z', type: 'handoff', feature: 'contact-form' }) + '\n');
    deir(sb, ['feature', 'new', 'Blog'], { cwd: repo });
    assert.equal(eventStore(repo).list({ feature: 'contact-form' }).length, 2);
    assert.ok(eventStore(repo).list().length >= before + 4, 'the old events and the new ones');
  });

  it('the hooks and the CLI in other processes write the same database this process reads, and tailing sees it', () => {
    const store = eventStore(repo);
    const cursor = store.cursor();
    const r = deir(sb, ['feature', 'new', 'Search page'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    const { events, cursor: next } = store.after(cursor);
    assert.ok(events.some((e) => e.type === 'feature.created'), events.map((e) => e.type).join(','));
    assert.ok(next > cursor);
    assert.deepEqual(store.after(next).events, []);
    assert.doesNotMatch(r.stderr, /experimental/i, 'no SQLite warning in the output');
  });

  it("an agent's tools cannot reach the database", () => {
    assert.ok(checkCommand('sqlite3 ~/.deir/deir.db "delete from events"'));
    assert.ok(checkCommand('node -e "x" C:\\Users\\a\\.deir\\deir.db'));
    assert.ok(decideToolCall({ tool_name: 'Write', tool_input: { file_path: '/home/a/.deir/deir.db-wal' } }));
  });
});

describe('state in SQLite: approvals', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'approvals-import', ['--no-githooks']);
  });
  after(() => sb.cleanup());

  it('folds and imports the old approvals.jsonl once: the first decision wins, pending stays pending', () => {
    const old = path.join(repo, '.deir', 'approvals.jsonl');
    fs.writeFileSync(old, [
      { type: 'requested', id: 'ap-111111', at: '2026-01-01T10:00:00.000Z', kind: 'G1', title: 'Spec for contact form', feature: 'contact-form', requested_by: 'isis' },
      { type: 'decided', id: 'ap-111111', decision: 'approved', source: 'chat', by: 'u-1', note: 'ok', at: '2026-01-01T10:10:00.000Z' },
      { type: 'decided', id: 'ap-111111', decision: 'rejected', source: 'cli', at: '2026-01-01T10:20:00.000Z' },
      { type: 'requested', id: 'ap-222222', at: '2026-01-01T11:00:00.000Z', kind: 'G2', title: 'Plan for contact form', feature: 'contact-form', requested_by: 'imhotep' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const r = deir(sb, ['approval', 'list'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ap-222222/);
    assert.equal(fs.existsSync(old), false);
    const all = listApprovals(repo);
    assert.deepEqual(all.map((a) => [a.id, a.status]), [['ap-111111', 'approved'], ['ap-222222', 'pending']]);
    assert.equal(all[0]?.decided_by, 'u-1');
    assert.equal(all[0]?.note, 'ok');
  });

  it('a request is not duplicated while pending, and only one decision lands', () => {
    const a = requestApproval(repo, { kind: 'G2', title: 'Plan again', feature: 'contact-form', requested_by: 'imhotep' });
    assert.equal(a.id, 'ap-222222', 'the pending one comes back');
    const done = appendDecision(repo, 'ap-222222', 'approved', 'dashboard', '', 'u-1');
    assert.equal(done.status, 'approved');
    assert.throws(() => appendDecision(repo, 'ap-222222', 'rejected', 'cli'), /already approved/);
    const r = deir(sb, ['approval', 'list'], { cwd: repo });
    assert.match(r.stdout, /ap-222222.*approved/, 'the CLI in another process reads the same rows');
  });
});

describe('state in SQLite: sessions and worktrees', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'sessions-import', ['--no-githooks']);
  });
  after(() => sb.cleanup());

  it('imports the old session files and worktrees.json once, and the hooks keep them current', () => {
    const dir = path.join(repo, '.deir', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'old-1.json'), JSON.stringify({ id: 'old-1', kind: 'work', role: 'chief-of-staff', feature: 'search', cwd: repo, started_at: '2026-01-01T09:00:00.000Z', last_at: '2026-01-01T09:30:00.000Z' }));
    fs.writeFileSync(path.join(dir, 'bad name.json'), '{"id":"bad name"}');
    fs.writeFileSync(path.join(repo, '.deir', 'worktrees.json'), JSON.stringify([{ path: path.join(sb.dir, 'wt-search'), feature: 'search', branch: 'deir/search', created_at: '2026-01-01T09:00:00.000Z' }]));
    const r = deir(sb, ['hook', 'session-start'], { cwd: repo, input: JSON.stringify({ session_id: 'new-1', source: 'startup' }) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(dir), false, 'the sessions folder is moved aside');
    assert.equal(fs.existsSync(path.join(repo, '.deir', 'worktrees.json')), false);
    const ids = listSessions(repo).map((s) => s.id);
    assert.ok(ids.includes('old-1') && ids.includes('new-1'), ids.join(','));
    assert.equal(ids[0], 'new-1', 'the most recent first');
    assert.deepEqual(listWorktrees(repo).map((w) => w.feature), ['search']);
  });
});

describe('state in SQLite: feature status, the active feature and releases', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'features-import', ['--no-githooks']);
  });
  after(() => sb.cleanup());

  it('imports each status.json, active.json and release file once; the documents stay in the folder', () => {
    const fdir = path.join(repo, '.deir', 'features', 'checkout');
    fs.mkdirSync(fdir, { recursive: true });
    fs.writeFileSync(path.join(fdir, 'brief.md'), '# Checkout\n');
    fs.writeFileSync(path.join(fdir, 'status.json'), JSON.stringify({ slug: 'checkout', title: 'Checkout', kind: 'feature', lane: 'full', stage: 'build', branch: 'deir/checkout', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z', gates: { G1: 'approved' }, agents: {} }));
    fs.mkdirSync(path.join(repo, '.deir', 'local'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.deir', 'local', 'active.json'), JSON.stringify({ feature: 'checkout' }));
    fs.mkdirSync(path.join(repo, '.deir', 'releases'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.deir', 'releases', '1.0.0.yaml'), 'version: 1.0.0\ntitle: First\nstatus: draft\nfeatures: [checkout]\nmarketing: none\ncreated_at: 2026-01-03T00:00:00.000Z\n');
    const r = deir(sb, ['feature', 'status'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /checkout/);
    assert.deepEqual(listFeatures(repo), ['checkout']);
    assert.equal(loadFeature(repo, 'checkout').gates.G1, 'approved');
    assert.equal(activeFeature(repo), 'checkout');
    assert.deepEqual(listReleases(repo), ['1.0.0']);
    assert.deepEqual(loadRelease(repo, '1.0.0').features, ['checkout']);
    assert.equal(fs.existsSync(path.join(fdir, 'status.json')), false);
    assert.ok(fs.existsSync(path.join(fdir, 'brief.md')), 'documents stay files');
    assert.equal(fs.existsSync(path.join(repo, '.deir', 'releases', '1.0.0.yaml')), false);
  });
});

describe('state in SQLite: the spend ledger', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('imports ledger.jsonl and the transcript counters once, then records new spend', () => {
    fs.mkdirSync(path.join(sb.deirHome, 'state', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(sb.deirHome, 'ledger.jsonl'), [
      { day: '2026-01-01', at: '2026-01-01T10:00:00.000Z', company: 'northwind', project: 'willow-studio', agent: 'ptah', usd: 1.25, input_tokens: 100, output_tokens: 50, source: 'claude-code-transcript', session: 's-1' },
      { day: '2026-01-02', at: '2026-01-02T10:00:00.000Z', company: 'northwind', project: 'willow-studio', agent: 'neith', usd: 0.5, input_tokens: 10, output_tokens: 5, source: 'manual' },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    fs.writeFileSync(path.join(sb.deirHome, 'state', 'sessions', 'abc.json'), JSON.stringify({ transcript: '/t/a.jsonl', lines: 12 }));
    const all = readLedger(sb.deirHome);
    assert.deepEqual(all.map((e) => [e.agent, e.usd, e.session ?? null]), [['ptah', 1.25, 's-1'], ['neith', 0.5, null]]);
    assert.equal(fs.existsSync(path.join(sb.deirHome, 'ledger.jsonl')), false);
    assert.equal(fs.existsSync(path.join(sb.deirHome, 'state', 'sessions')), false);
    assert.equal(homeDb(sb.deirHome).get<{ lines: number }>('SELECT lines FROM transcript_cursors WHERE key = ?', 'abc')?.lines, 12);
    recordSpend(sb.deirHome, { company: 'northwind', project: 'willow-studio', agent: 'maat', usd: 2, input_tokens: 1, output_tokens: 1, source: 'manual' });
    assert.equal(readLedger(sb.deirHome).length, 3);
  });
});

describe('state in SQLite: preferences and skill proposals', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('imports preferences.json and proposals.json once, and writes the database after that', () => {
    fs.mkdirSync(path.join(sb.deirHome, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(sb.deirHome, 'preferences.json'), JSON.stringify({ language: 'ar', persona: true, name: 'Sam Carter', avatar_color: 'gold' }));
    fs.writeFileSync(path.join(sb.deirHome, 'skills', 'proposals.json'), JSON.stringify({ version: 1, proposals: [{ id: 'p-1', source: 'example/skills', skill: 'forms' }] }));
    assert.equal(readPreferences(sb.deirHome).language, 'ar');
    assert.equal(readPreferences(sb.deirHome).name, 'Sam Carter');
    assert.deepEqual(readProposals(sb.deirHome).map((p) => p.id), ['p-1']);
    assert.equal(fs.existsSync(path.join(sb.deirHome, 'preferences.json')), false);
    assert.equal(fs.existsSync(path.join(sb.deirHome, 'skills', 'proposals.json')), false);
    writePreferences(sb.deirHome, { language: 'en' });
    const r = deir(sb, ['prefs'], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /en/);
  });
});

describe('state in SQLite: accounts', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('imports the old auth files once: the same people sign in, with their roles and live sessions', async () => {
    const { createUser, createSession, setMember, closeHomeDbs, resetImportChecks } = await import('@deir/core');
    // Make accounts the old way: in a home whose database is then deleted, keeping only the JSON files.
    const u = createUser({ name: 'Sam Carter', email: 'sam@example.com', password: 'a-long-password-1' }, sb.deirHome);
    setMember('northwind', u.id, 'admin', sb.deirHome);
    const { token } = createSession(u.id, sb.deirHome);
    const db = homeDb(sb.deirHome);
    const docs = db.all<{ key: string; value_json: string }>("SELECT key, value_json FROM settings WHERE key LIKE 'auth:%'");
    closeHomeDbs();
    resetImportChecks();
    for (const f of ['deir.db', 'deir.db-wal', 'deir.db-shm']) fs.rmSync(path.join(sb.deirHome, f), { force: true });
    fs.mkdirSync(path.join(sb.deirHome, 'auth'), { recursive: true });
    for (const d of docs) fs.writeFileSync(path.join(sb.deirHome, 'auth', `${d.key.slice(5)}.json`), d.value_json);
    assert.equal(authenticate('sam@example.com', 'a-long-password-1', sb.deirHome)?.id, u.id);
    assert.equal(sessionUser(token, sb.deirHome)?.id, u.id);
    assert.equal(listMembers('northwind', sb.deirHome)[0]?.role, 'admin');
    assert.deepEqual(fs.readdirSync(path.join(sb.deirHome, 'auth')).filter((f) => f.endsWith('.json')), [], 'every old file moved aside');
  });
});

describe('deir data import | status', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'data-import', ['--no-githooks']);
  });
  after(() => sb.cleanup());

  it('lists the old files, imports them all on a human\'s run, and shows what was done', () => {
    fs.writeFileSync(path.join(sb.deirHome, 'ledger.jsonl'), JSON.stringify({ day: '2026-01-01', at: '2026-01-01T10:00:00.000Z', company: '', project: 'data-import', agent: 'ptah', usd: 1, input_tokens: 1, output_tokens: 1, source: 'manual' }) + '\n');
    fs.writeFileSync(path.join(repo, '.deir', 'approvals.jsonl'), JSON.stringify({ id: 'ap-333333', kind: 'G1', title: 'Spec', status: 'pending', requested_by: 'horus', created_at: '2026-01-01T00:00:00.000Z' }) + '\n');
    const dry = deir(sb, ['data', 'import', '--dry-run', '--json'], { cwd: sb.dir });
    assert.equal(dry.status, 0, dry.stderr);
    const stores = (JSON.parse(dry.stdout) as { pending: { store: string }[] }).pending.map((p) => p.store).sort();
    assert.deepEqual(stores, ['approvals', 'ledger']);
    assert.ok(fs.existsSync(path.join(sb.deirHome, 'ledger.jsonl')), 'a dry run moves nothing');
    const agent = deir(sb, ['data', 'import'], { cwd: sb.dir, env: { CLAUDECODE: '1' } });
    assert.notEqual(agent.status, 0);
    assert.match(agent.stderr, /human's step/);
    const run = deir(sb, ['data', 'import'], { cwd: sb.dir });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /ledger/);
    assert.match(run.stdout, /approvals/);
    assert.equal(fs.existsSync(path.join(sb.deirHome, 'ledger.jsonl')), false);
    const status = deir(sb, ['data', 'status'], { cwd: sb.dir });
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /still in old files: none/);
  });
});

describe('the state database is never committed', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'ignore-db', ['--no-githooks']);
  });
  after(() => sb.cleanup());

  it('git ignores database files and old state files kept after the import, anywhere under .deir', () => {
    for (const f of ['.deir/deir.db', '.deir/deir.db-wal', '.deir/deir.db-shm', '.deir/approvals.jsonl.migrated-2026-01-01', '.deir/features/checkout/status.json.migrated-2026-01-01']) {
      const r = git(sb, repo, ['check-ignore', '-q', '--no-index', f], true);
      assert.equal(r.status, 0, `${f} should be ignored`);
    }
    assert.notEqual(git(sb, repo, ['check-ignore', '-q', '--no-index', '.deir/project.yaml'], true).status, 0, 'project config stays tracked');
  });
});
