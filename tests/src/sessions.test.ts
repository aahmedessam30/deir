// Sessions: Horus as the main session, work sessions in their own worktree (sharing the main clone's .deir),
// direct sessions with one agent, "@Name" routing, and the human's preferences (language, persona).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  buildSessionBoard, cleanupFeatureSession, DEFAULT_SESSION_PREFS, eventStore, findProjectRoot, listSessions, listWorktrees, loadContext,
  machineRam, mainCloneOf, realPath, ownerName, resetNameCache, parseMention, preferenceLines, previewFor, readPreferences, recordSpend, resolveAgent, settleSessionBoard, writePreferences,
  type PrInfo,
} from '@deir/core';
import { officeApp } from './office-app.js';
import { deir, git, hook, initProject, sandbox, type Sandbox } from './helpers.js';

function context(r: { stdout: string }): string {
  const line = r.stdout.trim().split('\n').pop() ?? '{}';
  return String((JSON.parse(line) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext ?? '');
}

describe('preferences: the language and the persona', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'prefs');
  });
  after(() => sb.cleanup());

  it('default to English with the persona on', () => {
    assert.deepEqual(readPreferences(sb.deirHome), { language: 'en', persona: true, sessions: DEFAULT_SESSION_PREFS, name: '', name_asked: false, avatar_color: 'gold' });
    assert.deepEqual(DEFAULT_SESSION_PREFS, { cleanup: 'button', connector: false });
    const lines = preferenceLines(readPreferences(sb.deirHome), { name: 'Horus', company: 'Northwind' });
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /introduce yourself once per session/);
    assert.match(lines[0]!, /Ptah · Backend builder:/);
  });

  it('deir prefs switches them, and the session start follows', () => {
    let r = deir(sb, ['prefs', 'language', 'ar'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    r = deir(sb, ['prefs', 'persona', 'off'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readPreferences(sb.deirHome), { language: 'ar', persona: false, sessions: DEFAULT_SESSION_PREFS, name: '', name_asked: false, avatar_color: 'gold' });
    const text = context(hook(sb, 'session-start', { session_id: 'pref-1' }, repo));
    assert.match(text, /the human chose Arabic/);
    assert.doesNotMatch(text, /Persona:/);
    r = deir(sb, ['prefs', 'language', 'fr'], { cwd: repo });
    assert.notEqual(r.status, 0);
  });

  it('is the human\'s choice: an agent session is refused', () => {
    const r = deir(sb, ['prefs', 'language', 'en'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /human's choice/);
  });

  it('the office reads and writes them (the language switch)', async () => {
    const token = 'x'.repeat(32);
    const app = officeApp({ home: sb.deirHome, token, webDir: null });
    const first = await app.request(`http://127.0.0.1:4417/api/preferences?token=${token}`);
    assert.equal(first.status, 200);
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const auth = { Cookie: cookie, Origin: 'http://127.0.0.1:4417', 'Content-Type': 'application/json' };
    let res = await app.request('http://127.0.0.1:4417/api/preferences', { headers: auth });
    assert.equal(res.status, 200);
    res = await app.request('http://127.0.0.1:4417/api/preferences', { method: 'POST', headers: auth, body: JSON.stringify({ language: 'en', persona: true }) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { language: 'en', persona: true, sessions: DEFAULT_SESSION_PREFS, name: '', name_asked: false, avatar_color: 'gold' });
    res = await app.request('http://127.0.0.1:4417/api/preferences', { method: 'POST', headers: auth, body: JSON.stringify({ language: 'de' }) });
    assert.equal(res.status, 400);
    // The session rules on this machine: cleanup by button or automatic; the connector stays off. No RAM limit.
    res = await app.request('http://127.0.0.1:4417/api/preferences', { method: 'POST', headers: auth, body: JSON.stringify({ sessions: { cleanup: 'auto', ram_per_session_gb: 3 } }) });
    assert.equal(res.status, 200);
    assert.deepEqual(readPreferences(sb.deirHome).sessions, { cleanup: 'auto', connector: false });
    res = await app.request('http://127.0.0.1:4417/api/preferences', { method: 'POST', headers: auth, body: JSON.stringify({ sessions: { cleanup: 'sometimes' } }) });
    assert.equal(res.status, 400);
    writePreferences(sb.deirHome, { language: 'en', persona: true, sessions: DEFAULT_SESSION_PREFS, name: '', name_asked: false, avatar_color: 'gold' });
  });
});

describe('the owner\'s name: never "Local"', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => {
    resetNameCache();
    sb.cleanup();
  });

  it('is the name given, else git\'s user.name, else the OS account\'s name, else none (the dashboard says Boss)', () => {
    resetNameCache({ git: 'Git Person', os: 'OS Person' });
    assert.deepEqual(ownerName(sb.deirHome), { name: 'Git Person', source: 'git' });
    resetNameCache({ git: '', os: 'OS Person' });
    assert.deepEqual(ownerName(sb.deirHome), { name: 'OS Person', source: 'os' });
    resetNameCache({ git: '', os: '' });
    assert.deepEqual(ownerName(sb.deirHome), { name: '', source: 'none' });
    writePreferences(sb.deirHome, { name: '  Sam   Carter\n', name_asked: true });
    assert.deepEqual(ownerName(sb.deirHome), { name: 'Sam Carter', source: 'given' });
  });

  it('Profile saves the name and the avatar color, and the office shows them at once', async () => {
    resetNameCache({ git: 'Git Person', os: '' });
    writePreferences(sb.deirHome, { name: '', name_asked: false });
    const token = 'n'.repeat(32);
    const app = officeApp({ home: sb.deirHome, token: 'n'.repeat(32), webDir: null });
    const first = await app.request(`http://127.0.0.1:4417/api/auth/me?token=${token}`);
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const auth = { Cookie: cookie, Origin: 'http://127.0.0.1:4417', 'Content-Type': 'application/json' };
    let me = (await first.json()) as { user: { name: string; color?: string } };
    assert.equal(me.user.name, 'Git Person');
    let res = await app.request('http://127.0.0.1:4417/api/profile/name', { headers: auth });
    assert.deepEqual(await res.json(), { name: '', asked: false, suggestion: 'Git Person', shown: 'Git Person', source: 'git', fallback: 'Git Person', fallback_source: 'git' });
    res = await app.request('http://127.0.0.1:4417/api/preferences', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Sam', avatar_color: 'lapis', language: 'ar', persona: false }) });
    assert.equal(res.status, 200);
    me = (await (await app.request('http://127.0.0.1:4417/api/auth/me', { headers: auth })).json()) as typeof me;
    assert.deepEqual([me.user.name, me.user.color], ['Sam', 'lapis']);
    assert.equal(readPreferences(sb.deirHome).name_asked, true);
    res = await app.request('http://127.0.0.1:4417/api/preferences', { method: 'POST', headers: auth, body: JSON.stringify({ avatar_color: 'purple' }) });
    assert.equal(res.status, 400);
    // Emptied, the name falls back again; the first-run question counts as asked.
    res = await app.request('http://127.0.0.1:4417/api/profile/name', { method: 'POST', headers: auth, body: JSON.stringify({ name: '' }) });
    assert.deepEqual(await res.json(), { name: '', asked: true });
    me = (await (await app.request('http://127.0.0.1:4417/api/auth/me', { headers: auth })).json()) as typeof me;
    assert.equal(me.user.name, 'Git Person');
  });
});

describe('sessions: Horus, work sessions and direct sessions', () => {
  let sb: Sandbox;
  let repo: string;
  let wt: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'sessions', ['--no-githooks']);
    const r = deir(sb, ['feature', 'new', 'Checkout page', '--slug', 'checkout'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
  });
  after(() => sb.cleanup());

  it('a plain session is Horus, recorded with its id', () => {
    const text = context(hook(sb, 'session-start', { session_id: 'horus-1', source: 'startup' }, repo));
    assert.match(text, /this is the main session; you are Horus/);
    assert.match(text, /deir session start <feature>/);
    assert.match(text, /كمّل/);
    const s = listSessions(repo).find((x) => x.id === 'horus-1');
    assert.equal(s?.kind, 'horus');
    assert.equal(s?.role, 'chief-of-staff');
    assert.ok(eventStore(repo).list().some((e) => e.type === 'session.started' && e.session === 'horus-1'));
  });

  it('agents are found by name, role or the role\'s first word', () => {
    const ctx = loadContext(repo);
    assert.equal(resolveAgent(ctx.company, 'ptah')?.role, 'backend-builder');
    assert.equal(resolveAgent(ctx.company, 'backend')?.role, 'backend-builder');
    assert.equal(resolveAgent(ctx.company, '@Ptah')?.role, 'backend-builder');
    assert.equal(resolveAgent(ctx.company, 'nobody'), undefined);
    assert.equal(parseMention(ctx.company, '@ptah add the orders endpoint')?.message, 'add the orders endpoint');
    assert.equal(parseMention(ctx.company, 'email me @ptah'), null);
  });

  it('"@Ptah ..." in Horus\'s session is passed to that subagent', () => {
    const text = context(hook(sb, 'user-prompt-submit', { session_id: 'horus-1', prompt: '@Ptah how is the orders API going?' }, repo));
    assert.match(text, /addressed Ptah \(backend-builder\) directly/);
    assert.match(text, /Ptah · Backend builder:/);
  });

  it('deir session start makes a worktree on the feature branch that shares .deir', () => {
    const r = deir(sb, ['session', 'start', 'checkout', '--no-open'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    wt = path.join(path.dirname(repo), `${path.basename(repo)}-checkout`);
    assert.ok(fs.existsSync(path.join(wt, '.git')), 'worktree created');
    assert.equal(git(sb, wt, ['branch', '--show-current']).stdout, 'deir/checkout');
    assert.ok(fs.existsSync(path.join(wt, '.claude', 'agents')), 'agents rendered in the worktree');
    assert.ok(fs.existsSync(path.join(wt, '.claude', 'settings.local.json')), 'hooks rendered in the worktree');
    assert.ok(!fs.existsSync(path.join(wt, '.deir')), 'no second .deir');
    // Git reports real paths (/private/var on macOS, long names on Windows); the temp path may not be one.
    assert.equal(realPath(mainCloneOf(wt) ?? ''), realPath(repo));
    assert.equal(realPath(findProjectRoot(path.join(wt, 'app')) ?? ''), realPath(repo), 'found from a subfolder too');
    assert.equal(listWorktrees(repo)[0]?.feature, 'checkout');
    assert.match(r.stdout, /Open it in a new terminal/);
  });

  it('a session in the worktree is the work session for that feature, and its events carry the session', () => {
    const text = context(hook(sb, 'session-start', { session_id: 'work-1' }, wt));
    assert.match(text, /work session for feature "checkout"/);
    const s = listSessions(repo).find((x) => x.id === 'work-1');
    assert.equal(s?.kind, 'work');
    assert.equal(s?.feature, 'checkout');
    const file = path.join(repo, '.deir', 'features', 'checkout', 'brief.md');
    const r = hook(sb, 'post-tool-use', { session_id: 'work-1', tool_name: 'Read', tool_input: { file_path: file } }, wt);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(eventStore(repo).list().some((e) => e.type === 'file.read' && e.session === 'work-1' && e.feature === 'checkout'));
  });

  it('a session running as one agent is a direct session', () => {
    const text = context(hook(sb, 'session-start', { session_id: 'direct-1', agent_type: 'backend-builder' }, repo));
    assert.match(text, /direct session with you, Ptah \(backend-builder\)/);
    assert.equal(listSessions(repo).find((x) => x.id === 'direct-1')?.kind, 'direct');
  });

  it('deir chat resolves the agent and prints the command for an agent session', () => {
    let r = deir(sb, ['chat', 'backend', '--print'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Ptah · Backend builder/);
    assert.match(r.stdout, /claude --agent ptah/);
    r = deir(sb, ['chat', 'nobody'], { cwd: repo });
    assert.notEqual(r.status, 0);
  });

  it('a new work session starts at once: sessions are not limited by RAM, which is only shown', () => {
    assert.deepEqual(machineRam(2 * 1024 ** 3, 16 * 1024 ** 3), { total_gb: 16, free_gb: 2 });
    let r = deir(sb, ['feature', 'new', 'Search box', '--slug', 'search'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    r = deir(sb, ['session', 'start', 'search', '--no-open'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(listWorktrees(repo).some((w) => w.feature === 'search'));
    assert.ok(!fs.existsSync(path.join(repo, '.deir', 'session-queue.json')), 'no queue');
  });

  it('the sessions board: status, PR, preview, cost and time per session, and the end at merge', () => {
    const ctx = loadContext(repo);
    recordSpend(sb.deirHome, { company: ctx.company.id, project: ctx.project.id, agent: 'backend-builder', usd: 0.42, input_tokens: 1000, output_tokens: 200, source: 'test', session: 'work-1' });
    hook(sb, 'post-tool-use', { session_id: 'work-1', tool_name: 'Read', tool_input: { file_path: path.join(repo, '.deir', 'features', 'checkout', 'brief.md') }, agent_type: 'backend-builder' }, wt);
    const pr = (state: PrInfo['state']) => () => ({ number: 7, state, url: 'https://example.com/pr/7', draft: false });
    let b = buildSessionBoard(ctx.project, { home: sb.deirHome, prLookup: pr('OPEN') });
    const card = b.cards.find((c) => c.id === 'work-1');
    assert.ok(card, 'the work session is on the board');
    assert.equal(card.feature, 'checkout');
    assert.equal(card.status, 'review', 'an open PR is ready for review');
    assert.equal(card.pr?.number, 7);
    assert.equal(card.cost.usd, 0.42);
    assert.equal(card.cost.input_tokens, 1000);
    assert.ok(card.members.includes('chief-of-staff'));
    assert.equal(typeof card.minutes, 'number');
    assert.equal(card.cleanup, 'none', 'nothing to clean up while it runs');
    // Preview links: the feature's own link wins over the project's template.
    assert.equal(previewFor({ preview: 'https://{branch_slug}.preview.test' }, { slug: 'checkout', branch: 'deir/checkout' }), 'https://deir-checkout.preview.test');
    assert.equal(previewFor({ preview: 'https://{slug}.preview.test' }, { slug: 'checkout', branch: 'x', preview_url: 'http://localhost:3000' }), 'http://localhost:3000');
    assert.equal(previewFor({}, { slug: 'checkout', branch: 'x' }), undefined);
    // deir feature preview sets, shows and clears a feature's link; only http(s) is taken.
    let r = deir(sb, ['feature', 'preview', 'checkout', 'https://checkout.preview.test'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    r = deir(sb, ['feature', 'preview', 'checkout', '--json'], { cwd: repo });
    assert.equal(JSON.parse(r.stdout).preview_url, 'https://checkout.preview.test');
    assert.equal(buildSessionBoard(ctx.project, { home: sb.deirHome, prLookup: pr('OPEN') }).cards.find((c) => c.id === 'work-1')?.preview, 'https://checkout.preview.test');
    assert.notEqual(deir(sb, ['feature', 'preview', 'checkout', 'javascript:alert(1)'], { cwd: repo }).status, 0);
    r = deir(sb, ['feature', 'preview', 'checkout', '--clear'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    r = deir(sb, ['feature', 'preview', 'checkout', '--json'], { cwd: repo });
    assert.equal(JSON.parse(r.stdout).preview_url, null);
    // Merged: the session ends; cleanup is by button unless the rules say automatic.
    b = buildSessionBoard(ctx.project, { home: sb.deirHome, prLookup: pr('MERGED') });
    const done = b.finished.find((c) => c.id === 'work-1');
    assert.equal(done?.status, 'ended');
    assert.ok(!b.cards.some((c) => c.id === 'work-1'));
    assert.ok(['ready', 'dirty'].includes(done?.cleanup ?? ''), done?.cleanup);
    assert.deepEqual(settleSessionBoard(repo, b), [], 'button mode cleans nothing by itself');
    assert.ok(listSessions(repo).find((s) => s.id === 'work-1')?.ended_at, 'the merge is recorded on the session');
    assert.ok(fs.existsSync(wt), 'the worktree is still there');
  });

  it('cleanup takes away a finished worktree and keeps its branch; git refuses one with changes', () => {
    const search = listWorktrees(repo).find((w) => w.feature === 'search')!;
    fs.writeFileSync(path.join(search.path, 'wip.txt'), 'not committed\n');
    assert.throws(() => cleanupFeatureSession(repo, 'search'), /git kept the worktree/);
    assert.ok(fs.existsSync(search.path), 'nothing lost');
    fs.rmSync(path.join(search.path, 'wip.txt'));
    const r = deir(sb, ['session', 'cleanup', 'search'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.notEqual(r.status, 0, 'an agent session cannot clean up');
    const ok = deir(sb, ['session', 'cleanup', 'search'], { cwd: repo });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /branch deir\/search is kept/);
    assert.ok(!fs.existsSync(search.path), 'the worktree is gone (only Deir\'s rendered files were in it)');
    assert.ok(!listWorktrees(repo).some((w) => w.feature === 'search'));
    assert.equal(git(sb, repo, ['branch', '--list', 'deir/search']).stdout.replace(/^[*+ ]+/, ''), 'deir/search');
  });

  it('deir session list shows both, and close removes the worktree but keeps the branch', () => {
    let r = deir(sb, ['session', 'list', '--json'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    const data = JSON.parse(r.stdout) as { sessions: unknown[]; worktrees: unknown[] };
    assert.ok(data.sessions.length >= 3);
    assert.equal(data.worktrees.length, 1);
    r = deir(sb, ['session', 'board', '--json'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(Array.isArray((JSON.parse(r.stdout) as { cards: unknown[] }).cards));
    r = deir(sb, ['session', 'close', 'checkout', '--force'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(wt));
    assert.equal(listWorktrees(repo).length, 0);
    assert.equal(git(sb, repo, ['branch', '--list', 'deir/checkout']).stdout.replace(/^[*+ ]+/, ''), 'deir/checkout');
  });
});
