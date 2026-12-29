// What belongs to this machine stays out of git: agent files name the CLI "deir" (no paths of this laptop),
// paths of this machine go in .deir/local.yaml, local settings are kept out of git, and the pre-commit hook
// refuses a commit that names a path of this machine or adds a file of its settings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { loadProject, machinePaths, saveProject, scanText } from '@deir/core';
import { deir, git, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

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

// The check once read the whole staged file, so a path committed long ago blocked every later change to that file.
describe('the pre-commit check reads what the commit adds', () => {
  let sb: Sandbox;
  let repo: string;
  let secret: string;
  let lock: string;
  let start: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    secret = path.join(sb.home, 'builds');
    lock = path.join(sb.dir, 'shared folder', '.heavy-suite.lock');
    fs.writeFileSync(path.join(repo, '.deir', 'local.yaml'), `heavy_lock: ${JSON.stringify(lock)}\n`);
    assert.equal(deir(sb, ['githooks', 'install', '--force'], { cwd: repo }).status, 0);
    git(sb, repo, ['add', '-A']);
    git(sb, repo, ['commit', '-q', '--no-verify', '-m', 'start']);
    start = git(sb, repo, ['rev-parse', 'HEAD']).stdout;
  });
  beforeEach(() => {
    git(sb, repo, ['merge', '--abort'], true);
    git(sb, repo, ['checkout', '-q', '-f', '-B', 'work', start]);
  });
  after(() => sb.cleanup());

  /** Put files in HEAD past the hook, as commits made before the check existed. */
  const old = (files: Record<string, string>) => {
    writeFiles(repo, files);
    git(sb, repo, ['add', '-A']);
    git(sb, repo, ['commit', '-q', '--no-verify', '-m', 'old']);
  };
  const commit = (files: Record<string, string> = {}) => {
    writeFiles(repo, files);
    git(sb, repo, ['add', '-A']);
    return git(sb, repo, ['commit', '-q', '-m', 'change'], true);
  };
  /** The "file:line" (or "file") of each refusal. */
  const places = (stderr: string) => [...stderr.matchAll(/^deir: (.+?) (?:names|is) /gm)].map((m) => m[1]);

  it('accepts a change beside a path that was already there', () => {
    const cases: [string, string, string][] = [
      ['a new line', `# Notes\nout: ${secret}\nend\n`, `# Notes\nout: ${secret}\nend\nnew\n`],
      ['a line added after a last line without a newline', `a\nout: ${secret}`, `a\nout: ${secret}\nnew\n`],
      ['line endings turned into CRLF', `a\nout: ${secret}\nb\n`, `a\r\nout: ${secret}\r\nb\r\nnew\r\n`],
      ['line endings turned into LF', `a\r\nout: ${secret}\r\nb\r\n`, `a\nout: ${secret}\nb\nnew\n`],
      ['the path taken out', `a\nout: ${secret}\nb\n`, 'a\nout: ./builds\nb\n'],
    ];
    for (const [name, before, after] of cases) {
      old({ 'my notes.md': before });
      const r = commit({ 'my notes.md': after });
      assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    }
  });

  it('refuses an added or edited line with a path, at its line in the new file, and says how to fix it', () => {
    old({ 'my notes.md': `\n\nold: ${secret}\nkeep\nend\n` });
    const added = commit({ 'my notes.md': `\n\nfirst\nold: ${secret}\nkeep\nnew: ${path.join(secret, 'site')}\nend\n` });
    assert.notEqual(added.status, 0);
    assert.deepEqual(places(added.stderr), ['my notes.md:6']);
    assert.ok(added.stderr.includes(path.join(secret, 'site')), 'the path found is named');
    assert.match(added.stderr, /relative to the project/);

    // An edited line is refused even when the path was in it before: the commit writes that line again, git cannot
    // tell it from a new one, and its author is there to fix it.
    const edited = commit({ 'my notes.md': `\n\nold and edited: ${secret}\nkeep\nend\n` });
    assert.deepEqual(places(edited.stderr), ['my notes.md:3']);
  });

  it('counts every line of a new or copied file, and only the changed lines of a renamed one', () => {
    const body = `one\ntwo\nold: ${secret}\nfour\nfive\nsix\n`;
    assert.deepEqual(places(commit({ 'new file.md': body }).stderr), ['new file.md:3']);
    const long = `${'x'.repeat(99)}\n`.repeat(12_000);
    assert.deepEqual(places(commit({ 'new file.md': 'clean\n', 'long.txt': `${long}out: ${secret}\n` }).stderr), ['long.txt:12001'], 'a file over 1 MB');
    fs.rmSync(path.join(repo, 'long.txt'));

    old({ 'new file.md': body });
    assert.deepEqual(places(commit({ 'copy.md': body }).stderr), ['copy.md:3']);
    fs.rmSync(path.join(repo, 'copy.md'));
    git(sb, repo, ['add', '-A']);
    git(sb, repo, ['mv', 'new file.md', 'moved file.md']);
    const leak = commit({ 'moved file.md': `${body}more: ${secret}\n` });
    assert.deepEqual(places(leak.stderr), ['moved file.md:7']);
    const ok = commit({ 'moved file.md': `${body}seven\n` });
    assert.equal(ok.status, 0, ok.stderr);
  });

  it('lets a merge bring in lines the other branch already has, and refuses the ones written while resolving it', () => {
    old({ 'a.md': 'top\nmiddle\nend\n' });
    git(sb, repo, ['checkout', '-q', '-b', 'other']);
    old({ 'a.md': `top\ntheirs: ${secret}\nend\n`, 'theirs.md': `x\nout: ${secret}\n` });
    git(sb, repo, ['checkout', '-q', 'work']);
    old({ 'a.md': 'top\nours\nend\n' });
    assert.notEqual(git(sb, repo, ['merge', 'other'], true).status, 0, 'a conflict');
    const leak = commit({ 'a.md': `top\nours\ntheirs: ${secret}\nend\nresolved: ${secret}\n` });
    assert.deepEqual(places(leak.stderr), ['a.md:5']);
    const ok = commit({ 'a.md': `top\nours\ntheirs: ${secret}\nend\n` });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(git(sb, repo, ['log', '-1', '--format=%P']).stdout, / /, 'a merge commit');
  });

  it("refuses this machine's own files whole, whatever the change", () => {
    const files = ['.claude/settings.local.json', '.deir/local.yaml'];
    git(sb, repo, ['add', '-f', ...files]);
    assert.deepEqual(places(git(sb, repo, ['commit', '-m', 'local'], true).stderr).sort(), files);
    git(sb, repo, ['commit', '-q', '--no-verify', '-m', 'local']);
    fs.appendFileSync(path.join(repo, '.deir', 'local.yaml'), '# a harmless line\n');
    assert.deepEqual(places(commit().stderr), ['.deir/local.yaml']);
    // Keep the lock setting for the other tests: git removes the file when it leaves this branch.
    git(sb, repo, ['reset', '-q', '--mixed', start]);
  });

  it('refuses the heavy lock file by its own path, not the folder it sits in', () => {
    const folder = path.dirname(lock);
    const fine = commit({ 'docs.md': `${folder}\n${path.join(folder, 'site', 'README.md')}\n${lock}-old\n` });
    assert.equal(fine.status, 0, fine.stderr);
    const leak = commit({ 'docs.md': `The lock is ${lock}.\n` });
    assert.deepEqual(places(leak.stderr), ['docs.md:1']);
    assert.match(leak.stderr, /names the heavy lock file/);
  });

  it('still scans whole files with --all', () => {
    old({ 'old.md': `\n\nout: ${secret}\n` });
    const r = deir(sb, ['privacy', 'check', '--all', '--json'], { cwd: repo });
    const { findings } = JSON.parse(r.stdout) as { findings: { file: string; line: number }[] };
    assert.deepEqual(findings.map((f) => `${f.file}:${f.line}`), ['old.md:3']);
  });

  it('finds a path in either slash, doubled, in any letter case, before CRLF and with spaces', () => {
    const dir = path.join(sb.dir, 'My Work', 'site');
    const paths = machinePaths(repo, [{ label: 'a folder', dir }]);
    const forward = dir.replace(/\\/g, '/');
    const cases = [dir, forward, forward.replace(/\//g, '\\'), JSON.stringify(dir), dir.toUpperCase(), `${dir}\r`, `"${dir}"`];
    for (const text of cases) assert.equal(scanText('a.md', `x\nsee ${text}\nx`, paths)[0]?.line, 2, text);
  });
});
