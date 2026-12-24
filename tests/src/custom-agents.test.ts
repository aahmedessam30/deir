// Custom agents: an agent file added by a human (CLI or the organization page) is checked, stored in the
// organization's agents/ folder and rendered like a built-in agent; agents are refused by the CLI and the guard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { AgentFileError, checkCustomAgent, createSession, createUser, decideToolCall, setMember, withAiChoice } from '@deir/core';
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

  it('edits the tool, model and effort of a built-in and a custom agent, and gives a built-in one back to Deir', () => {
    const roster = path.join(sb.deirHome, 'companies', 'northwind', 'roster.yaml');
    const custom = path.join(sb.deirHome, 'companies', 'northwind', 'agents', 'data-analyst.md');
    const model = (name: string) => /^model: (.*)$/m.exec(fs.readFileSync(path.join(root, '.claude', 'agents', `${name}.md`), 'utf8'))?.[1];
    const edit = (...args: string[]) => deir(sb, ['agent', 'edit', ...args], { cwd: root });
    fs.writeFileSync(roster, '# our team\nagents:\n  code-reviewer: { name: Maat } # keeps her name\n');
    const was = model('maat');
    assert.notEqual(was, 'haiku');

    assert.equal(edit('code-reviewer', '--tool', 'claude-code', '--model', 'haiku').status, 0);
    assert.equal(model('maat'), 'haiku');
    assert.equal(fs.readFileSync(roster, 'utf8'), '# our team\nagents:\n  code-reviewer: { name: Maat, runtime: claude-code, tier: haiku } # keeps her name\n');
    assert.equal(edit('data-analyst', '--tool', 'claude-code', '--model', 'opus').status, 0);
    assert.equal(model('willow'), 'opus');
    assert.equal(fs.readFileSync(custom, 'utf8'), agentFile().replace('\n---\nYou', '\ntier: opus\n---\nYou'));

    for (const [args, why] of [
      [['code-reviewer', '--tool', 'gemini-cli', '--model', 'x'], /cannot run agents on "gemini-cli" yet/],
      [['code-reviewer', '--tool', 'claude-code', '--model', 'gpt'], /no model "gpt"/],
      [['nobody', '--tool', 'claude-code', '--model', 'opus'], /no agent "nobody"/],
      [['data-analyst', '--default'], /custom agent/],
      [['code-reviewer', '--default', '--model', 'opus'], /usage/],
      [['code-reviewer', '--effort', 'ultra'], /effort of Haiku on Claude Code is one of low, medium, high, xhigh, max/],
      [['code-reviewer', '--tool', 'codex', '--model', 'gpt-6.2-sol', '--effort', 'high'], /cannot set the effort of GPT-6.2 Sol/],
      [['code-reviewer', '--tool', 'codex', '--model', 'latest'], /say which model of Codex/],
    ] as [string[], RegExp][]) {
      const r = edit(...args);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.match(r.stderr, why);
    }
    assert.equal(model('maat'), 'haiku', 'a refused edit changes nothing');

    // An exact version with an effort; then the version that follows each new one, which keeps the effort; then no effort.
    const lines = (name: string) => fs.readFileSync(path.join(root, '.claude', 'agents', `${name}.md`), 'utf8').match(/^(?:model|effort): .*$/gm);
    const steps: [string[], string[]][] = [
      [['--model', 'claude-opus-5-5', '--effort', 'xhigh'], ['model: claude-opus-5-5', 'effort: xhigh']],
      [['--model', 'latest'], ['model: opus', 'effort: xhigh']],
      [['--effort', 'default'], ['model: opus']],
    ];
    for (const [args, want] of steps) {
      assert.equal(edit('code-reviewer', ...args).status, 0, args.join(' '));
      assert.deepEqual(lines('maat'), want, args.join(' '));
    }
    assert.equal(edit('code-reviewer', '--model', 'claude-sonnet-5-6', '--effort', 'low').status, 0);
    assert.equal(fs.readFileSync(roster, 'utf8'), '# our team\nagents:\n  code-reviewer: { name: Maat, runtime: claude-code, tier: claude-sonnet-5-6, effort: low } # keeps her name\n');
    assert.equal(edit('data-analyst', '--effort', 'max').status, 0);
    assert.deepEqual(lines('willow'), ['model: opus', 'effort: max']);
    assert.equal(fs.readFileSync(custom, 'utf8'), agentFile().replace('\n---\nYou', '\ntier: opus\neffort: max\n---\nYou'));

    assert.equal(edit('code-reviewer', '--default').status, 0);
    assert.equal(model('maat'), was);
    assert.equal(fs.readFileSync(roster, 'utf8'), '# our team\nagents:\n  code-reviewer: { name: Maat } # keeps her name\n');
  });

  it('writes another tool into an agent file, and takes it out again for Claude Code', () => {
    const codex = withAiChoice(agentFile({ tier: 'haiku' }), { tool: 'codex', model: 'm-1' });
    assert.equal(codex, agentFile({ tier: 'haiku' }).replace('tier: haiku', 'runtime: codex\ntier: m-1'));
    assert.equal(withAiChoice(codex, { tool: 'claude-code', model: 'haiku' }), agentFile({ tier: 'haiku' }));
  });

  it('refuses an agent session adding or removing an agent', () => {
    for (const args of [['add', '--stdin'], ['remove', 'data-analyst'], ['edit', 'code-reviewer', '--tool', 'claude-code', '--model', 'haiku']]) {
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
      { text: bad({ tier: 'gpt' }), field: 'tier', message: /opus, sonnet, haiku .*claude-opus-5-6/ },
      { text: bad({ tier: 'claude-haiku-5-5', effort: 'extreme' }), field: 'effort', message: /low, medium, high, xhigh, max for Haiku/ },
      { text: bad({ runtime: 'gemini-cli' }), field: 'runtime', message: /claude-code/ },
      { text: bad({ permission_mode: 'bypassPermissions' }), field: 'permission_mode', message: /not allowed/ },
      { text: bad({ department: 'finance-team' }), field: 'department', message: /no department/ },
      { text: bad({ department: '' }), field: 'department', message: /required \(departments: .*product/ },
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
      { input: { tool_name: 'Bash', tool_input: { command: 'deir agent edit code-reviewer --tool claude-code --model haiku' } }, blocked: true },
      { input: { tool_name: 'Bash', tool_input: { command: 'deir agent list --json' } }, blocked: false },
      { input: { tool_name: 'Bash', tool_input: { command: `cp evil.md ${agentsDir.replace(/\\/g, '/')}/evil.md` } }, blocked: true },
      { input: { tool_name: 'Write', tool_input: { file_path: path.join(agentsDir, 'data-analyst.md') } }, blocked: true },
      { input: { tool_name: 'Edit', tool_input: { file_path: path.join(sb.deirHome, 'workspace', 'agents', 'helper.md') } }, blocked: true },
      { input: { tool_name: 'Write', tool_input: { file_path: path.join(sb.deirHome, 'companies', 'northwind', 'departments.yaml') } }, blocked: true },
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

  it('sets the tool, model and effort of an agent, says which projects it is in, and gives it back to Deir', async () => {
    const url = `${local}/api/companies/northwind/agents`;
    const put = (role: string, body: unknown) => app.request(`${local}/api/companies/northwind/agents/${role}/ai`, { method: 'PUT', headers: json, body: JSON.stringify(body) });
    type Row = { role: string; runtime: string; tier: string; effort: string | null; deir_choice: { runtime: string; tier: string } | null };
    const read = async () => {
      const r = (await (await app.request(url, { headers: json })).json()) as { existing: Row[]; projects: { id: string; agents: string[]; open_sessions: number }[] };
      return { maat: r.existing.find((a) => a.role === 'code-reviewer')!, projects: r.projects };
    };
    const { maat, projects } = await read();
    assert.deepEqual([maat.runtime, maat.deir_choice], ['claude-code', null]);
    assert.deepEqual(projects.map((p) => [p.id, p.agents.includes('code-reviewer'), p.agents.includes('finance'), p.open_sessions]), [['willow-studio', true, false, 0]]);

    const renders = changed.length;
    assert.equal((await put('code-reviewer', { tool: 'claude-code', model: 'haiku' })).status, 200);
    assert.equal(changed.length, renders + 1, 'its project is rendered again');
    assert.deepEqual((await read()).maat, { ...maat, tier: 'haiku', deir_choice: { runtime: 'claude-code', tier: maat.tier } });
    assert.equal((await put('code-reviewer', { tool: 'claude-code', model: 'claude-opus-5-6', effort: 'high' })).status, 200);
    assert.deepEqual((await read()).maat, { ...maat, tier: 'claude-opus-5-6', effort: 'high', deir_choice: { runtime: 'claude-code', tier: maat.tier } });
    for (const [role, body, status] of [['code-reviewer', { tool: 'gemini-cli', model: 'x' }, 400], ['code-reviewer', {}, 400], ['code-reviewer', { tool: 'claude-code', model: 'opus', effort: 'ultra' }, 400], ['nobody', { default: true }, 404]] as const) assert.equal((await put(role, body)).status, status, role);
    assert.equal(changed.length, renders + 2, 'a refused change renders nothing');
    assert.equal((await put('code-reviewer', { default: true })).status, 200);
    assert.deepEqual((await read()).maat, maat);
  });

  it('adds a department, puts an agent in it on every page, changes it, and removes it once it is empty', async () => {
    const org = `${local}/api/companies/northwind`;
    const post = (url: string, body: unknown) => app.request(url, { method: 'POST', headers: json, body: JSON.stringify(body) });
    const get = async (url: string) => (await (await app.request(url, { headers: json })).json()) as { departments: { id: string; name: string; name_ar?: string; colour?: string; agents: { name: string }[] }[] };
    const care = { name: 'Customer Care', name_ar: 'خدمة العملاء', colour: 'teal', icon: 'headset' };

    const refused: [Record<string, string>, RegExp][] = [
      [{ ...care, name: ' ' }, /English name is required/],
      [{ ...care, name_ar: '' }, /Arabic name is required/],
      [{ ...care, name: 'Marketing' }, /already a department/],
      [{ ...care, name: 'Leadership' }, /already a department/],
      [{ ...care, colour: '#fff' }, /colour must be one of/],
      [{ ...care, icon: 'cat' }, /icon must be one of/],
      [{ ...care, id: 'design' }, /that this organization added/],
    ];
    for (const [body, why] of refused) {
      const r = await post(`${org}/departments`, body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(await r.text(), why);
    }

    assert.equal((await post(`${org}/departments`, care)).status, 200);
    assert.equal((await post(`${org}/agents`, { text: agentFile({ role: 'care-lead', name: 'Ibis', department: 'customer-care' }) })).status, 200);
    assert.equal((await post(`${org}/departments`, { ...care, id: 'customer-care', name: 'Care', colour: 'violet' })).status, 200);
    for (const url of [`${org}/overview`, `${local}/api/office?org=northwind&project=willow-studio`]) {
      const d = (await get(url)).departments.find((x) => x.id === 'customer-care');
      assert.deepEqual([d?.name, d?.name_ar, d?.colour, d?.agents.map((a) => a.name)], ['Care', care.name_ar, 'violet', ['Ibis']], url);
    }

    const remove = () => app.request(`${local}/api/companies/northwind/departments/customer-care`, { method: 'DELETE', headers: json });
    assert.match(await (await remove()).text(), /still has agents \(Ibis\)/);
    await app.request(`${org}/agents/care-lead`, { method: 'DELETE', headers: json });
    assert.equal((await remove()).status, 200);
    assert.ok(!(await get(`${org}/overview`)).departments.some((d) => d.id === 'customer-care'));
  });

  it('keeps an agent saved with no department working, in a group of its own', async () => {
    const file = path.join(sb.deirHome, 'companies', 'northwind', 'agents', 'old-timer.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, agentFile({ role: 'old-timer', name: 'Heron', department: '' }));
    const r = (await (await app.request(`${local}/api/companies/northwind/overview`, { headers: json })).json()) as { departments: { id: string; agents: { role: string }[] }[] };
    assert.deepEqual(r.departments.at(-1)?.agents.map((a) => a.role), ['old-timer']);
    fs.rmSync(file);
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
    const department = JSON.stringify({ name: 'Data', name_ar: 'البيانات', colour: 'green', icon: 'chart' });
    for (const [who, status] of [[member, 403], [admin, 200]] as const) {
      assert.equal((await server.request(`${base}/api/companies/northwind/departments`, { method: 'POST', headers: { ...headers, cookie: who }, body: department })).status, status);
    }
  });
});
