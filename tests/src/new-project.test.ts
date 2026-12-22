// New projects without code: no stack detection, the architect proposes a stack, the human approves it
// in chat, and "deir stack detect --merge" adds what the scaffolded code shows. Plus the stack catalog.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { decideToolCall, listApprovals, loadProject } from '@deir/core';
import { deir, gitRepo, hook, sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('deir init --new', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    // A repo with a README only; even a package.json would not be detected for a new project.
    repo = gitRepo(sb, 'northwind-web', { 'README.md': '# Northwind web\n', 'package.json': JSON.stringify({ dependencies: { vue: '^3' } }) });
  });
  after(() => sb.cleanup());

  it('skips stack detection and leaves the stack to the architect', () => {
    const r = deir(sb, ['init', '--company', 'northwind', '--project', 'northwind-web', '--new'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /new project, no code yet/);
    assert.match(r.stdout, /not chosen yet/);
    const p = loadProject(repo);
    assert.equal(p.status, 'new');
    assert.equal(p.stack_proposed_by, 'architect');
    assert.deepEqual(p.stack.frontend, [], 'vue was not detected');
    assert.equal(p.has_ui, false);
    assert.match(fs.readFileSync(path.join(repo, '.deir', 'project.yaml'), 'utf8'), /proposed_by: architect/);
    assert.match(fs.readFileSync(path.join(sb.deirHome, 'companies', 'northwind', 'projects.yaml'), 'utf8'), /status: new/);
    const skill = fs.readFileSync(path.join(repo, '.claude', 'skills', 'deir-feature-flow', 'SKILL.md'), 'utf8');
    assert.match(skill, /This is a new project: the stack comes first/);
    assert.match(skill, /stack propose/);
  });

  it('refuses to hand work to a builder before the stack is approved', () => {
    deir(sb, ['feature', 'new', 'Landing page', '--slug', 'landing'], { cwd: repo });
    const r = deir(sb, ['handoff', '--feature', 'landing', '--from', 'imhotep', '--to', 'neith'], { cwd: repo });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /stack of northwind-web is not approved yet/);
  });

  it('the architect proposes a stack: a "stack" approval; unknown ids are refused', () => {
    assert.equal(deir(sb, ['stack', 'propose', '--stack', 'frontend=not-a-stack'], { cwd: repo }).status, 1);
    const r = deir(sb, ['stack', 'propose', '--stack', 'frontend=react,tailwind,typescript;backend=laravel;database=mysql', '--note', 'team knows Laravel'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    const ap = listApprovals(repo, { status: 'pending' }).find((a) => a.kind === 'stack');
    assert.ok(ap);
    assert.match(ap.title, /frontend=react,tailwind,typescript; backend=laravel; database=mysql/);
  });

  it('only a human sets a stack directly', () => {
    const r = deir(sb, ['stack', 'set', '--stack', 'backend=go'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(r.status, 3);
    assert.ok(decideToolCall({ tool_name: 'Bash', tool_input: { command: 'deir stack set --stack "backend=go"' } }));
    assert.equal(decideToolCall({ tool_name: 'Bash', tool_input: { command: 'deir stack propose --stack "backend=go"' } }), null);
    assert.ok(decideToolCall({ tool_name: 'Write', tool_input: { file_path: path.join(repo, '.deir', 'project.yaml') } }), 'agents cannot edit project.yaml');
  });

  it('approving the stack in chat writes it into project.yaml and re-renders the agents', () => {
    const r = hook(sb, 'user-prompt-submit', { prompt: 'موافق على الستاك' }, repo);
    assert.match(r.stdout, /stack \(stack\) approved/);
    const p = loadProject(repo);
    assert.deepEqual(p.stack.backend, ['laravel']);
    assert.deepEqual(p.stack.frontend, ['react', 'tailwind', 'typescript']);
    assert.equal(p.stack_proposed_by, undefined);
    assert.equal(p.has_ui, true);
    assert.equal(p.status, 'new', 'still no code');
    assert.match(fs.readFileSync(path.join(repo, '.claude', 'agents', 'ptah.md'), 'utf8'), /laravel-boost/);
    assert.equal(deir(sb, ['handoff', '--feature', 'landing', '--from', 'imhotep', '--to', 'neith'], { cwd: repo }).status, 1, 'G1/G2 still apply');
  });

  it('stack detect --merge adds what the scaffolded code shows and makes the project active', () => {
    writeFiles(repo, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' }, 'require-dev': { 'pestphp/pest': '^3' } }) });
    const r = deir(sb, ['stack', 'detect', '--merge'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    const p = loadProject(repo);
    assert.equal(p.status, 'active');
    assert.ok(p.stack.qa.includes('pest'));
    assert.ok(p.stack.frontend.includes('vue'), 'detected ids are added');
    assert.ok(p.stack.frontend.includes('react'), 'nothing approved is removed');
  });

  it('init --new --stack declares the stack, with no proposal needed', () => {
    const other = gitRepo(sb, 'api', { 'README.md': '# api\n' });
    const r = deir(sb, ['init', '--company', 'northwind', '--project', 'northwind-api', '--new', '--stack', 'backend=go;database=postgres'], { cwd: other });
    assert.equal(r.status, 0, r.stderr);
    const p = loadProject(other);
    assert.deepEqual([p.status, p.stack_proposed_by, p.stack.backend], ['new', undefined, ['go']]);
  });
});

