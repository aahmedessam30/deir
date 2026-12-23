// What belongs to this machine stays out of git: agent files name the CLI "deir" (no paths of this laptop),
// paths of this machine go in .deir/local.yaml, local settings are kept out of git, and the pre-commit hook
// refuses a commit that names a path of this machine or adds a file of its settings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadProject, machinePaths, saveProject, scanText } from '@deir/core';
import { deir, git, initProject, sandbox, type Sandbox } from './helpers.js';

const walk = (dir: string): string[] =>
  fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])) : [];

describe('privacy guard', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
  });
  after(() => sb.cleanup());

  it('writes agent files and skills that name no path of this machine', () => {
    const files = [...walk(path.join(repo, '.claude', 'agents')), ...walk(path.join(repo, '.claude', 'skills')), path.join(repo, 'CLAUDE.md')].filter((f) => fs.existsSync(f));
    assert.ok(files.length > 3);
    const paths = machinePaths(repo, [{ label: 'the Deir CLI', dir: path.resolve('packages', 'cli') }, { label: 'node', dir: path.dirname(process.execPath) }]);
    const leaks = files.flatMap((f) => scanText(path.relative(repo, f), fs.readFileSync(f, 'utf8'), paths));
    assert.deepEqual(leaks, []);
    assert.match(fs.readFileSync(path.join(repo, '.claude', 'skills', 'deir-feature-flow', 'SKILL.md'), 'utf8'), /`deir handoff --feature/);
  });

  it('keeps the local Claude Code settings out of git, and names them in the sync report', () => {
    assert.ok(fs.existsSync(path.join(repo, '.claude', 'settings.local.json')));
    assert.equal(git(sb, repo, ['check-ignore', '-q', '.claude/settings.local.json'], true).status, 0);
    const r = deir(sb, ['sync'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /files of this machine only[\s\S]*\/\.claude\/settings\.local\.json/);
  });

  it('moves a path of this machine out of project.yaml into .deir/local.yaml', () => {
    const lock = path.join(sb.dir, 'shared', '.heavy-suite.lock');
    const cfg = path.join(repo, '.deir', 'project.yaml');
    fs.appendFileSync(cfg, `heavy_lock: ${lock}\n`);
    assert.equal(loadProject(repo).heavy_lock, lock, 'the old place is still read');
    saveProject(loadProject(repo));
    assert.doesNotMatch(fs.readFileSync(cfg, 'utf8'), /^heavy_lock:/m);
    assert.match(fs.readFileSync(path.join(repo, '.deir', 'local.yaml'), 'utf8'), /heavy_lock:/);
    assert.equal(loadProject(repo).heavy_lock, lock);
    assert.match(fs.readFileSync(path.join(repo, '.deir', '.gitignore'), 'utf8'), /^local\.yaml$/m);
  });

  it('counts only the real folders of this machine, with either slash, not made-up example paths', () => {
    const paths = machinePaths(repo);
    assert.deepEqual(scanText('fixture.test.ts', "checkPath('C:\\\\Users\\\\Sam\\\\code\\\\site') // /home/sam/code", paths), []);
    const forward = scanText('a.md', `cache: ${repo.replace(/\\/g, '/')}/cache`, paths);
    const doubled = scanText('a.json', JSON.stringify({ dir: path.join(repo, 'cache') }), paths);
    assert.equal(forward.length, 1);
    assert.equal(doubled.length, 1);
    assert.match(forward[0]!.why, /this clone|your home folder/, 'the clone may sit under the home folder');
  });

  it('refuses a commit that names a path of this machine or adds its local settings, and lets a clean one through', () => {
    const inst = deir(sb, ['githooks', 'install', '--force'], { cwd: repo });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    fs.writeFileSync(path.join(repo, 'notes.md'), `Build output goes to ${path.join(sb.home, 'builds')}\n`);
    git(sb, repo, ['add', 'notes.md']);
    const check = deir(sb, ['privacy', 'check'], { cwd: repo });
    assert.equal(check.status, 1);
    assert.match(check.stdout, /notes\.md:1 names your home folder/);
    const leak = git(sb, repo, ['commit', '-m', 'notes'], true);
    assert.notEqual(leak.status, 0, 'the pre-commit hook refuses it');
    assert.match(leak.stderr, /notes\.md:1 names your home folder[\s\S]*refused/);

    fs.writeFileSync(path.join(repo, 'notes.md'), 'Build output goes to ./builds\n');
    git(sb, repo, ['add', 'notes.md']);
    git(sb, repo, ['add', '-f', '.claude/settings.local.json']);
    const local = deir(sb, ['privacy', 'check', '--json'], { cwd: repo });
    assert.equal(local.status, 1);
    const found = (JSON.parse(local.stdout) as { findings: { file: string; why: string }[] }).findings;
    assert.deepEqual(found.map((f) => f.file), ['.claude/settings.local.json']);
    assert.match(found[0]!.why, /local Claude Code settings/);

    git(sb, repo, ['restore', '--staged', '.claude/settings.local.json']);
    const ok = git(sb, repo, ['commit', '-q', '-m', 'notes'], true);
    assert.equal(ok.status, 0, ok.stderr);
  });
});
