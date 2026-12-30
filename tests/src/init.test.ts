import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { asArray, asRecord, detectStack, enabledAgents, loadCompany, loadProject, readJson, stackProblems } from '@deir/core';
import { deir, git, gitRepo, sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('stack detect', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('finds stacks in subfolders (a Flutter app and a Go API side by side)', () => {
    const dir = path.join(sb.dir, 'mobile');
    writeFiles(dir, { 'app/pubspec.yaml': 'name: app\n', 'api/go.mod': 'module x\n' });
    const s = detectStack(dir);
    assert.deepEqual(s.mobile, ['flutter']);
    assert.deepEqual(s.backend, ['go']);
    assert.ok(s.qa.includes('flutter-test') && s.qa.includes('go-test'));
  });
});

describe('deir init end to end (temp git repo)', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = gitRepo(sb, 'willow');
    writeFiles(repo, { '.claude/settings.local.json': JSON.stringify({ permissions: { allow: ['Bash(npm test)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }) });
  });
  after(() => sb.cleanup());

  it('creates the company, registers the project, writes .deir/, renders the agents, skills, /feature and AGENTS.md, and sets the git hooks path', () => {
    const r = deir(sb, ['init', '--company', 'northwind', '--project', 'willow-studio', '--name', 'Willow Studio', '--runtimes', 'claude-code,codex', '--all-agents'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(sb.deirHome, 'companies', 'northwind', 'company.yaml')));
    assert.match(fs.readFileSync(path.join(sb.deirHome, 'companies', 'northwind', 'projects.yaml'), 'utf8'), /willow-studio/);
    const project = fs.readFileSync(path.join(repo, '.deir', 'project.yaml'), 'utf8');
    assert.match(project, /laravel/);
    assert.match(project, /has_ui: true/);
    assert.ok(fs.existsSync(path.join(repo, '.deir', 'capabilities.lock.json')));

    // the 22 enabled agents (the marketing team too) for Claude Code, not Bes or Khonsu
    const agents = fs.readdirSync(path.join(repo, '.claude', 'agents')).sort();
    assert.equal(agents.length, 22);
    assert.ok(!agents.includes('bes.md') && !agents.includes('khonsu.md'));
    for (const a of ['horus.md', 'maat.md', 'hapi.md', 'ptah.md', 'neith.md']) assert.ok(agents.includes(a), a);
    const ptah = fs.readFileSync(path.join(repo, '.claude', 'agents', 'ptah.md'), 'utf8');
    assert.match(ptah, /^---\nname: ptah\n/);
    assert.match(ptah, /\nmodel: opus\n/);
    assert.match(ptah, /backend=laravel/);
    assert.doesNotMatch(ptah, /laravel-b/, 'a skill that is not installed is not named');
    assert.match(fs.readFileSync(path.join(repo, '.claude', 'agents', 'thoth.md'), 'utf8'), /\nmodel: sonnet\n/);

    // the orchestration skill, a handoff skill per agent, the /feature command and AGENTS.md
    const skills = fs.readdirSync(path.join(repo, '.claude', 'skills'));
    assert.ok(skills.includes('deir-feature-flow'));
    assert.equal(skills.filter((s) => s.startsWith('deir-handoff-')).length, 22);
    assert.match(fs.readFileSync(path.join(repo, '.claude', 'commands', 'feature.md'), 'utf8'), /\$ARGUMENTS/);
    const agentsMd = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
    assert.match(agentsMd, /<!-- deir:deir:start -->/);
    assert.match(agentsMd, /<!-- deir:deir-codex:start -->/);
    assert.ok(fs.existsSync(path.join(repo, '.agents', 'skills', 'deir-agent-maat', 'SKILL.md')));

    // core.hooksPath points at .deir/githooks and machine-local files stay out of git
    assert.equal(git(sb, repo, ['config', '--get', 'core.hooksPath']).stdout, '.deir/githooks');
    assert.ok(fs.existsSync(path.join(repo, '.deir', 'githooks', 'pre-push')));
    assert.match(fs.readFileSync(path.join(repo, '.deir', '.gitignore'), 'utf8'), /githooks\//);
  });

  it('merges hooks into settings.local.json in exec form, keeping user settings, idempotently', () => {
    const file = path.join(repo, '.claude', 'settings.local.json');
    const first = fs.readFileSync(file, 'utf8');
    const s = asRecord(readJson(file, {}));
    assert.deepEqual(asRecord(s.permissions).allow, ['Bash(npm test)']);
    const hooks = asRecord(s.hooks);
    for (const ev of ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart', 'SubagentStart', 'SubagentStop', 'Stop']) assert.ok(hooks[ev], ev);
    const pre = asRecord(asArray(asRecord(asArray(hooks.PreToolUse)[0]).hooks)[0]);
    assert.equal(pre.command, process.execPath);
    assert.deepEqual(asArray(pre.args).slice(1), ['hook', 'pre-tool-use']);
    const stopCommands = asArray(hooks.Stop).flatMap((g) => asArray(asRecord(g).hooks)).map((h) => asRecord(h).command);
    assert.ok(stopCommands.includes('echo mine'), 'user hook kept');

    assert.equal(deir(sb, ['sync'], { cwd: repo }).status, 0);
    assert.equal(deir(sb, ['sync'], { cwd: repo }).status, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), first, 'sync twice gives the same settings');
  });

  it('removes a renamed agent\'s old files on sync', () => {
    fs.writeFileSync(path.join(sb.deirHome, 'companies', 'northwind', 'roster.yaml'), 'agents:\n  backend-builder: { name: Ptahotep }\n');
    assert.equal(deir(sb, ['sync'], { cwd: repo }).status, 0);
    const agents = fs.readdirSync(path.join(repo, '.claude', 'agents'));
    assert.ok(agents.includes('ptahotep.md') && !agents.includes('ptah.md'));
    assert.ok(!fs.existsSync(path.join(repo, '.claude', 'skills', 'deir-handoff-ptah')));
  });
});

describe('tests/fixtures/northwind', () => {
  it('loads as a DEIR_HOME: company, roster overrides and a valid project stack', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'northwind');
    const company = loadCompany('northwind', root);
    assert.equal(company.name, 'Northwind');
    assert.equal(enabledAgents(company).length, 22);
    assert.equal(company.departments.flatMap((d) => d.agents).find((a) => a.role === 'code-reviewer')?.runtime, 'codex');
    const project = loadProject(path.join(root, 'willow-studio'));
    assert.deepEqual(stackProblems(project.stack), []);
    assert.deepEqual(project.stack.qa, ['pest', 'vitest', 'playwright']);
  });
});
