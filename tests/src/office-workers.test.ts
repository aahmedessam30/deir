// Sessions and sub-agents on the office floor: a session's name from Claude Code, the sub-agent start and
// stop hooks (role working, then done), which sub-agent types stand for which role, that nothing of a
// prompt or an output is stored, and that these hooks never fail whatever they are sent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildSessionBoard, claudeTranscriptPath, eventStore, loadContext, messagesOf, nameUnnamedSessions, readSessionTitle, roleForAgentType, runningSubagents, sessionNames } from '@deir/core';
import { officeStatuses, subagentBusyRoles } from '@deir/server';
import { deir, hook, initProject, sandbox, type Sandbox } from './helpers.js';

const S1 = '7f3a9c21-0b6e-4d2a-9a51-1c2d3e4f5a6b';
const S2 = 'b41e88d0-5c7f-4e19-8f02-6a7b8c9d0e1f';
const SECRET = 'PROMPT-TEXT-NEVER-STORED';

describe('office workers: sessions by name, sub-agents by role', () => {
  let sb: Sandbox;
  let repo: string;
  let tdir: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    tdir = path.join(sb.dir, 'transcripts');
    fs.mkdirSync(tdir);
  });
  after(() => sb.cleanup());

  const transcript = (id: string, lines: unknown[]) => {
    const file = path.join(tdir, `${id}.jsonl`);
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return file;
  };

  it("reads the session's title from Claude Code: the last given title in the transcript, else its side file, else the made-up title", () => {
    const t1 = transcript(S1, [
      { type: 'user', message: { content: SECRET } },
      { type: 'custom-title', customTitle: 'First name', sessionId: S1 },
      { type: 'assistant', message: { content: [{ type: 'text', text: SECRET }] } },
      { type: 'agent-name', agentName: '  Northwind\tAPI  ', sessionId: S1 },
    ]);
    assert.equal(readSessionTitle(t1, S1), 'Northwind API');
    assert.equal(readSessionTitle(t1, 'another-session'), null, "another session's title is not taken");
    const t2 = transcript(S2, [{ type: 'user', message: { content: SECRET } }]);
    assert.equal(readSessionTitle(t2, S2), null);
    fs.mkdirSync(path.join(tdir, S2));
    fs.writeFileSync(path.join(tdir, S2, 'custom-title.json'), JSON.stringify({ customTitle: 'Willow Studio web', by: 'user' }));
    assert.equal(readSessionTitle(t2, S2), 'Willow Studio web');
    assert.equal(readSessionTitle(path.join(tdir, 'missing.jsonl'), 'x'), null);
    assert.equal(readSessionTitle('', 'x'), null);

    // a session nobody named takes Claude Code's made-up title, but a given name always wins
    const id = 'c0ffee00-1111-4222-8333-444455556666';
    const file = transcript(id, [{ type: 'ai-title', aiTitle: 'Northwind invoices', sessionId: id }, { type: 'user', message: { content: SECRET } }]);
    assert.equal(readSessionTitle(file, id), 'Northwind invoices');
    fs.appendFileSync(file, JSON.stringify({ type: 'custom-title', customTitle: 'NW · Northwind API', sessionId: id }) + '\n' + JSON.stringify({ type: 'ai-title', aiTitle: 'Later guess', sessionId: id }) + '\n');
    assert.equal(readSessionTitle(file, id), 'NW · Northwind API');
  });

  it('the board names a session its hooks never named, from where Claude Code keeps its transcript (read once)', () => {
    const conf = path.join(sb.dir, 'claude-config');
    const id = 'd00dfeed-1111-4222-8333-444455556666';
    const cwd = path.join(sb.dir, 'work', 'northwind');
    const file = claudeTranscriptPath(conf, cwd, id);
    assert.ok(file.startsWith(path.join(conf, 'projects')) && file.endsWith(`${id}.jsonl`));
    assert.equal(path.basename(path.dirname(file)), cwd.replace(/[^A-Za-z0-9]/g, '-'));
    assert.equal(claudeTranscriptPath(conf, cwd, '../x'), '');
    const cards = [{ id, cwd }, { id: 'no-transcript-here', cwd }, { id: S1, cwd, name: 'Kept as it is' }];
    assert.deepEqual(nameUnnamedSessions(repo, cards, { configDir: conf, record: false }).map((c) => c.name), [undefined, undefined, 'Kept as it is']);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ type: 'custom-title', customTitle: 'OPS · Release 1.3', sessionId: id }) + '\n');
    assert.equal(nameUnnamedSessions(repo, cards, { configDir: conf, record: false })[0]!.name, 'OPS · Release 1.3');
    assert.equal(sessionNames(repo).has(id), false, 'a viewer reads it, nothing is recorded');
    nameUnnamedSessions(repo, cards, { configDir: conf });
    assert.equal(sessionNames(repo).get(id), 'OPS · Release 1.3');
    nameUnnamedSessions(repo, [{ id, cwd }], { configDir: conf });
    assert.equal(eventStore(repo).list({ type: 'session.named' }).filter((e) => e.session === id).length, 1, 'recorded once');
  });

  it('session hooks record the name once and again when it changes; the board and messages carry it', () => {
    const t1 = path.join(tdir, `${S1}.jsonl`);
    assert.equal(hook(sb, 'session-start', { session_id: S1, transcript_path: t1, source: 'startup' }, repo).status, 0);
    assert.equal(hook(sb, 'user-prompt-submit', { session_id: S1, transcript_path: t1, prompt: SECRET }, repo).status, 0);
    assert.equal(hook(sb, 'session-start', { session_id: S2, transcript_path: path.join(tdir, `${S2}.jsonl`) }, repo).status, 0);
    const named = () => eventStore(repo).list({ type: 'session.named' }).filter((e) => e.session === S1 || e.session === S2);
    assert.equal(named().length, 2, 'one name per session, not one per prompt');
    fs.appendFileSync(t1, JSON.stringify({ type: 'custom-title', customTitle: 'Northwind API v2', sessionId: S1 }) + '\n');
    assert.equal(hook(sb, 'stop', { session_id: S1, transcript_path: t1 }, repo).status, 0);
    assert.equal(sessionNames(repo).get(S1), 'Northwind API v2');
    assert.equal(sessionNames(repo).get(S2), 'Willow Studio web');
    const ctx = loadContext(repo);
    const board = buildSessionBoard(ctx.project, { home: sb.deirHome, prLookup: () => null });
    assert.deepEqual(board.cards.map((c) => c.name).sort(), ['Northwind API v2', 'Willow Studio web']);
  });

  it('maps sub-agent types to Deir roles: role, slug or name, common names; not Claude Code’s own types', () => {
    const { company } = loadContext(repo);
    const cases: [string, string | null][] = [
      ['code-reviewer', 'code-reviewer'], ['maat', 'code-reviewer'], ['Maat', 'code-reviewer'], ['security-reviewer', 'security-reviewer'],
      ['sekhmet', 'security-reviewer'], ['test-writer', 'qa-tester'], ['designer', 'ui-designer'], ['builder', 'backend-builder'],
      ['frontend', 'frontend-builder'], ['plugin-name:code-reviewer', 'code-reviewer'], ['ptah', 'backend-builder'],
      ['general-purpose', null], ['Explore', null], ['Plan', null], ['statusline-setup', null], ['totally-unknown-thing', null], ['', null],
    ];
    for (const [type, role] of cases) assert.equal(roleForAgentType(company, type), role, type);
    assert.equal(roleForAgentType(company, 42), null);
    assert.equal(roleForAgentType(company, 'x'.repeat(500)), null);
  });

  it('sub-agent start: the role works; stop: done. Only role, session, id and time are stored', () => {
    const extra = { prompt: SECRET, tool_input: { prompt: SECRET, description: SECRET }, last_assistant_message: SECRET, agent_transcript_path: '' };
    assert.equal(hook(sb, 'subagent-start', { session_id: S1, agent_id: 'agent-a1', agent_type: 'code-reviewer', ...extra }, repo).status, 0);
    assert.equal(hook(sb, 'subagent-start', { session_id: S1, agent_id: 'agent-a2', agent_type: 'general-purpose', ...extra }, repo).status, 0);
    const started = eventStore(repo).list({ type: 'agent.started' });
    assert.equal(started.length, 1, "Claude Code's own sub-agent types record nothing");
    assert.deepEqual({ actor: started[0]!.actor, session: started[0]!.session, data: started[0]!.data }, { actor: 'code-reviewer', session: S1, data: { agent_id: 'agent-a1' } });
    const { company } = loadContext(repo);
    const roles = company.departments.flatMap((d) => d.agents);
    let busy = subagentBusyRoles(eventStore(repo).list());
    assert.deepEqual([...busy], ['code-reviewer']);
    assert.equal(officeStatuses(roles, eventStore(repo).list(), new Set(), Date.now(), busy).get('code-reviewer')?.status, 'working');
    assert.deepEqual(runningSubagents(eventStore(repo).list()), [{ role: 'code-reviewer', session: S1 }]);
    const ctx = loadContext(repo);
    const runningIn = (id: string) => buildSessionBoard(ctx.project, { home: sb.deirHome, prLookup: () => null }).cards.find((c) => c.id === id)?.running;
    assert.deepEqual(runningIn(S1), ['code-reviewer'], 'the board knows which session the sub-agent runs in');
    assert.deepEqual(runningIn(S2), []);

    assert.equal(hook(sb, 'subagent-stop', { session_id: S1, agent_id: 'agent-a1', agent_type: 'maat', ...extra }, repo).status, 0);
    busy = subagentBusyRoles(eventStore(repo).list());
    assert.equal(busy.size, 0);
    assert.deepEqual(runningIn(S1), []);
    assert.equal(officeStatuses(roles, eventStore(repo).list(), new Set(), Date.now(), busy).get('code-reviewer')?.status, 'done');
    const comms = messagesOf(null, 'willow-studio', eventStore(repo).list());
    assert.ok(comms.some((m) => m.event === 'agent.started' && m.to === 'code-reviewer' && m.session_name === 'Northwind API v2'));

    // nothing of a prompt, a description or an output reached the store
    const all = JSON.stringify(eventStore(repo).list());
    assert.ok(!all.includes(SECRET), 'prompt or output text was stored');
  });

  it('the non-guard hooks never fail or block, whatever they are sent', () => {
    const inputs = ['{not json', '[]', '42', 'null', '', JSON.stringify({ agent_type: { x: 1 }, agent_id: ['a'], session_id: '../../etc', transcript_path: 7 }),
      JSON.stringify({ session_id: S1, transcript_path: path.join(tdir, 'nope', 'x.jsonl'), agent_type: 'maat', agent_id: 'id with spaces' })];
    for (const event of ['subagent-start', 'subagent-stop', 'session-start', 'user-prompt-submit', 'stop', 'post-tool-use']) {
      for (const input of inputs) {
        const r = deir(sb, ['hook', event], { cwd: repo, input });
        assert.equal(r.status, 0, `${event} with ${input.slice(0, 30)}: ${r.stderr}`);
      }
    }
    // outside a Deir project: nothing recorded, still fine
    const outside = path.join(sb.dir, 'elsewhere-office');
    fs.mkdirSync(outside);
    assert.equal(hook(sb, 'subagent-start', { session_id: S1, agent_id: 'z', agent_type: 'maat' }, outside).status, 0);
    // the guard keeps its own rule: unreadable input is refused
    assert.equal(deir(sb, ['hook', 'pre-tool-use'], { cwd: repo, input: '{not json' }).status, 2);
  });
});
