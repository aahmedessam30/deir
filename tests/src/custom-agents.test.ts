// Custom agents: an agent file added by a human (CLI or the organization page) is checked, stored in the
// organization's agents/ folder and rendered like a built-in agent; agents are refused by the CLI and the guard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { AgentFileError, checkCustomAgent, createSession, createUser, decideToolCall, setMember } from '@deir/core';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { deir, initProject, sandbox, type Sandbox } from './helpers.js';

const agentFile = (over: Record<string, string> = {}, body = 'You are {{name}}, the data analyst at {{company}}.') => {
  const meta: Record<string, string> = {
    role: 'data-analyst', name: 'Willow', description: 'Reads the product data and writes a short analysis.', department: 'product',
    tools: '[Read, Grep, Glob, Write]', disallowed_tools: '[WebFetch]', permission_mode: 'plan', capabilities: '[research]', ...over,
  };
  return `---\n${Object.entries(meta).filter(([, v]) => v !== '').map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}\n`;
};

describe('custom agents from the CLI', () => {
  let sb: Sandbox;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb);
  });
  after(() => sb.cleanup());

  it('adds an agent file, renders it with its permissions, copies a built-in agent, and removes it', () => {
    const file = path.join(sb.dir, 'willow.md');
    fs.writeFileSync(file, agentFile());
    const add = deir(sb, ['agent', 'add', '--file', file], { cwd: root });
    assert.equal(add.status, 0, add.stderr);
    assert.ok(fs.existsSync(path.join(sb.deirHome, 'companies', 'northwind', 'agents', 'data-analyst.md')));
    const rendered = fs.readFileSync(path.join(root, '.claude', 'agents', 'willow.md'), 'utf8');
    for (const line of ['tools: Read, Grep, Glob, Write, Skill', 'disallowedTools: WebFetch', 'permissionMode: plan', 'model: sonnet', 'You are Willow, the data analyst at Northwind.']) {
      assert.ok(rendered.includes(line), line);
    }

    assert.equal(deir(sb, ['agent', 'copy', 'code-reviewer', 'second-reviewer', '--name', 'Nut'], { cwd: root }).status, 0);
    assert.match(fs.readFileSync(path.join(root, '.claude', 'agents', 'nut.md'), 'utf8'), /You are Nut, the code reviewer at Northwind/);
    const list = JSON.parse(deir(sb, ['agent', 'list', '--json'], { cwd: root }).stdout) as { agents: { role: string; department: string }[] };
    assert.deepEqual(list.agents.map((a) => `${a.role}@${a.department}`), ['data-analyst@product', 'second-reviewer@engineering']);

    assert.equal(deir(sb, ['agent', 'remove', 'second-reviewer'], { cwd: root }).status, 0);
    assert.ok(!fs.existsSync(path.join(root, '.claude', 'agents', 'nut.md')));
  });

  it('refuses an agent session adding or removing an agent', () => {
    for (const args of [['add', '--stdin'], ['remove', 'data-analyst']]) {
      const r = deir(sb, ['agent', ...args], { cwd: root, input: agentFile({ role: 'other-analyst', name: 'Other' }), env: { CLAUDECODE: '1' } });
      assert.equal(r.status, 64, args.join(' '));
      assert.match(r.stderr, /only a human adds/);
    }
  });

  it('names every problem of an invalid agent file', () => {
    const bad = (over: Record<string, string>, body?: string) => agentFile({ role: 'new-analyst', name: 'Newt', ...over }, body);
    const cases: { text: string; field: string; message: RegExp }[] = [
      { text: 'role: x\n', field: 'file', message: /frontmatter/ },
      { text: bad({ role: 'Data Analyst' }), field: 'role', message: /lowercase/ },
      { text: bad({ role: 'code-reviewer', name: 'Other' }), field: 'role', message: /built-in/ },
      { text: bad({ name: 'Maat' }), field: 'name', message: /already exists/ },
      { text: bad({ description: '' }), field: 'description', message: /required/ },
      { text: bad({ colour: 'blue' }), field: 'colour', message: /unknown field/ },
      { text: bad({ tier: 'gpt' }), field: 'tier', message: /opus, sonnet, haiku/ },
      { text: bad({ permission_mode: 'bypassPermissions' }), field: 'permission_mode', message: /not allowed/ },
      { text: bad({ department: 'finance-team' }), field: 'department', message: /no department/ },
      { text: bad({ capabilities: '[mind-reading]' }), field: 'capabilities', message: /no capability/ },
      { text: bad({ tools: '[Read]', disallowed_tools: '[Read]' }), field: 'disallowed_tools', message: /in tools and/ },
      { text: bad({}, ''), field: 'body', message: /required/ },
    ];
    for (const c of cases) {
      assert.throws(
        () => checkCustomAgent('northwind', c.text, sb.deirHome),
        (e: unknown) => e instanceof AgentFileError && e.problems.some((p) => p.field === c.field && c.message.test(p.message)),
        `${c.field}: ${c.message}`,
      );
    }
  });

  it('guards the custom agents from agents: the command and the files', () => {
    const agentsDir = path.join(sb.deirHome, 'companies', 'northwind', 'agents');
    const cases: { input: Record<string, unknown>; blocked: boolean }[] = [
      { input: { tool_name: 'Bash', tool_input: { command: 'deir agent add --file willow.md' } }, blocked: true },
      { input: { tool_name: 'PowerShell', tool_input: { command: 'node main.js agents copy code-reviewer x --name X' } }, blocked: true },
      { input: { tool_name: 'Bash', tool_input: { command: 'deir agent list --json' } }, blocked: false },
      { input: { tool_name: 'Bash', tool_input: { command: `cp evil.md ${agentsDir.replace(/\\/g, '/')}/evil.md` } }, blocked: true },
      { input: { tool_name: 'Write', tool_input: { file_path: path.join(agentsDir, 'data-analyst.md') } }, blocked: true },
      { input: { tool_name: 'Edit', tool_input: { file_path: path.join(sb.deirHome, 'workspace', 'agents', 'helper.md') } }, blocked: true },
    ];
    for (const c of cases) assert.equal(decideToolCall({ cwd: root, ...c.input }) !== null, c.blocked, JSON.stringify(c.input));
  });
});

describe('custom agents on the organization page', () => {
  const token = 'agents-token-0123456789abcdef01';
  const local = 'http://127.0.0.1';
  const json = { 'x-deir-token': token, 'content-type': 'application/json', origin: local };
  let sb: Sandbox;
  let app: OfficeTestApp;
  const changed: string[] = [];
  before(() => {
    sb = sandbox();
    initProject(sb);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', onProjectChanged: (r) => changed.push(r) });
  });
  after(() => sb.cleanup());

  it('checks, adds, lists, starts a copy from and removes an agent', async () => {
    const url = `${local}/api/companies/northwind/agents`;
    const bad = await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ text: agentFile({ tier: 'gpt' }), check: true }) });
    assert.equal(bad.status, 400);
    const badBody = (await bad.json()) as { error: { code: string; details: { problems: { field: string }[] } } };
    assert.equal(badBody.error.code, 'invalid_agent_file');
    assert.deepEqual(badBody.error.details.problems.map((p) => p.field), ['tier']);

    const checked = await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ text: agentFile(), check: true }) });
    assert.equal(((await checked.json()) as { saved: boolean }).saved, false);
    assert.ok(!fs.existsSync(path.join(sb.deirHome, 'companies', 'northwind', 'agents', 'data-analyst.md')), 'a check saves nothing');

    assert.equal((await app.request(url, { method: 'POST', headers: json, body: JSON.stringify({ text: agentFile() }) })).status, 200);
    assert.equal(changed.length, 1, 'the organization\'s project is rendered again');
    const list = (await (await app.request(url, { headers: json })).json()) as { can_manage: boolean; agents: { role: string; permission_mode: string }[] };
    assert.ok(list.can_manage);
    assert.deepEqual(list.agents.map((a) => [a.role, a.permission_mode]), [['data-analyst', 'plan']]);

    const copy = (await (await app.request(`${local}/api/companies/northwind/agents/code-reviewer/file`, { headers: json })).json()) as { text: string };
    assert.match(copy.text, /^---\nrole: code-reviewer\nname: Maat\n/);

    assert.equal((await app.request(`${local}/api/companies/northwind/agents/data-analyst`, { method: 'DELETE', headers: json })).status, 200);
    assert.equal((await app.request(`${local}/api/companies/northwind/agents/code-reviewer`, { method: 'DELETE', headers: json })).status, 400, 'built-in agents are not removed');
  });

  it('lets owners and admins change the agents in server mode; members only read them', async () => {
    const base = 'http://office.test';
    const server = officeApp({ home: sb.deirHome, mode: 'server', webDir: null, database: ':memory:' });
    const cookie = (email: string, role: 'admin' | 'member') => {
      const u = createUser({ name: email.split('@')[0]!, email, password: 'a-long-password-1' }, sb.deirHome);
      setMember('northwind', u.id, role, sb.deirHome);
      return `deir_session=${createSession(u.id, sb.deirHome).token}`;
    };
    const admin = cookie('admin@example.com', 'admin');
    const member = cookie('member@example.com', 'member');
    const url = `${base}/api/companies/northwind/agents`;
    const headers = { 'content-type': 'application/json', origin: base };
    const body = JSON.stringify({ text: agentFile({ role: 'support-lead', name: 'Ibis' }) });
    assert.equal((await server.request(url, { headers: { ...headers, cookie: member } })).status, 200);
    assert.equal((await server.request(url, { method: 'POST', headers: { ...headers, cookie: member }, body })).status, 403);
    assert.equal((await server.request(`${url}/support-lead`, { method: 'DELETE', headers: { ...headers, cookie: member } })).status, 403);
    assert.equal((await server.request(url, { method: 'POST', headers: { ...headers, cookie: admin }, body })).status, 200);
  });
});
