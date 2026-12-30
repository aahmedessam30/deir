// Where a work item's change starts: the reviewers must read all of this item's change, and nothing else.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { closeHomeDbs, createFeature, itemChange, loadFeature, loadProject, recordItemBase, setItemBase, type Project } from '@deir/core';
import { deir, git, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const ITEM = 'opening-hours';

describe('the start of an item', () => {
  let sb: Sandbox;
  let template: string;
  let n = 0;
  before(() => {
    sb = sandbox();
    template = initProject(sb, 'template', ['--no-githooks']);
    git(sb, template, ['add', '-A']);
    git(sb, template, ['commit', '-q', '-m', 'deir']);
  });
  after(() => sb.cleanup());

  /** A copy of the project with one open item, and git in it. */
  function repo() {
    const root = path.join(sb.dir, `case-${(n += 1)}`);
    fs.cpSync(template, root, { recursive: true });
    const project: Project = loadProject(root);
    createFeature(root, { title: 'Opening hours', slug: ITEM, lane: 'full' });
    const g = (...args: string[]) => git(sb, root, args).stdout;
    return {
      root,
      project,
      g,
      commit(file: string) {
        writeFiles(root, { [file]: `${file}\n` });
        g('add', '--', file);
        g('commit', '-q', '-m', file);
      },
      seen: () => recordItemBase(project, ITEM, root),
      forget: () => g('reflog', 'expire', '--expire=now', '--all'),
    };
  }
  type Repo = ReturnType<typeof repo>;

  const CASES: { name: string; work: (r: Repo) => void; from: string | undefined; changed: string[] }[] = [
    {
      name: 'a branch from main',
      work: (r) => { r.g('switch', '-q', '-c', 'deir/opening-hours'); r.commit('mine.txt'); },
      from: 'main', changed: ['mine.txt'],
    },
    {
      name: 'a branch from another feature branch, with develop there too',
      work: (r) => { r.g('branch', 'develop'); r.g('switch', '-q', '-c', 'feature/menu'); r.commit('menu.txt'); r.g('switch', '-q', '-c', 'feature/hours'); r.commit('mine.txt'); },
      from: 'feature/menu', changed: ['mine.txt'],
    },
    {
      name: 'written down early: git forgets, then main is merged in',
      work: (r) => { r.g('switch', '-q', '-c', 'feature/hours'); r.seen(); r.forget(); r.commit('mine.txt'); r.g('switch', '-q', 'main'); r.commit('other.txt'); r.g('switch', '-q', 'feature/hours'); r.g('merge', '-q', '--no-edit', 'main'); },
      from: 'main', changed: ['mine.txt'],
    },
    {
      name: 'rebased on a newer main',
      work: (r) => { r.g('switch', '-q', '-c', 'feature/hours'); r.seen(); r.commit('mine.txt'); r.g('switch', '-q', 'main'); r.commit('other.txt'); r.g('switch', '-q', 'feature/hours'); r.g('rebase', '-q', 'main'); },
      from: 'main', changed: ['mine.txt'],
    },
    {
      name: 'the brief was written on an older branch, the work moved to its own',
      work: (r) => { r.g('switch', '-q', '-c', 'feature/menu'); r.commit('menu.txt'); r.seen(); r.g('switch', '-q', '-c', 'feature/hours'); r.commit('mine.txt'); },
      from: 'feature/menu', changed: ['mine.txt'],
    },
    {
      name: 'an older item, nothing written down: the only main-type branch',
      work: (r) => { r.g('switch', '-q', '-c', 'feature/hours'); r.commit('mine.txt'); r.forget(); },
      from: 'main', changed: ['mine.txt'],
    },
    {
      name: "an older item: the branch the project's flow names for PRs",
      work: (r) => { r.g('switch', '-q', '-c', 'develop'); r.commit('dev.txt'); writeFiles(r.root, { '.deir/flow.md': 'Open a PR to `develop`.\n' }); r.g('switch', '-q', '-c', 'feature/hours'); r.commit('mine.txt'); r.forget(); },
      from: 'develop', changed: ['mine.txt'],
    },
  ];
  for (const c of CASES) {
    it(c.name, () => {
      const r = repo();
      c.work(r);
      const change = itemChange(r.project, ITEM, r.root);
      assert.deepEqual({ from: change.base.branch, changed: change.changed }, { from: c.from, changed: c.changed });
    });
  }

  it('a branch fetched from the remote, with main and develop: it asks, and keeps the answer', () => {
    const r = repo();
    r.g('switch', '-q', '-c', 'develop');
    r.commit('dev.txt');
    r.g('switch', '-q', '-c', 'feature/hours');
    r.commit('mine.txt');
    const tip = r.g('rev-parse', 'HEAD');
    r.g('switch', '-q', 'develop');
    r.g('branch', '-q', '-D', 'feature/hours');
    r.g('remote', 'add', 'origin', r.root);
    r.g('update-ref', 'refs/remotes/origin/feature/hours', tip);
    r.g('switch', '-q', '-c', 'feature/hours', 'origin/feature/hours');
    assert.throws(() => itemChange(r.project, ITEM, r.root), /could be main or develop.*ask the human/s);
    setItemBase(r.project, ITEM, 'develop', r.root);
    assert.deepEqual(itemChange(r.project, ITEM, r.root).changed, ['mine.txt']);
  });

  it('deir session start writes down --base', () => {
    const r = repo();
    r.g('switch', '-q', '-c', 'feature/menu');
    r.commit('menu.txt');
    const start = r.g('rev-parse', 'HEAD');
    r.g('switch', '-q', 'main');
    const s = deir(sb, ['session', 'start', ITEM, '--base', 'feature/menu', '--no-open'], { cwd: r.root });
    assert.equal(s.status, 0, s.stderr);
    const base = loadFeature(r.root, ITEM).base;
    assert.deepEqual([base?.branch, base?.commit, base?.how], ['feature/menu', start, 'session']);
  });

  it('the command shows files not committed and new files, and refuses an empty change', () => {
    const r = repo();
    r.g('switch', '-q', '-c', 'feature/hours');
    const empty = deir(sb, ['feature', 'base', ITEM], { cwd: r.root });
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /nothing to review/);
    writeFiles(r.root, { 'composer.json': '{"edited":true}\n', 'app/Hours.php': '<?php\n' });
    const c = JSON.parse(deir(sb, ['feature', 'base', ITEM, '--json'], { cwd: r.root }).stdout) as { changed: string[]; untracked: string[] };
    assert.deepEqual([c.changed, c.untracked], [['composer.json'], ['app/Hours.php']]);
  });

  it('the first file written on the branch writes the start down', () => {
    const r = repo();
    r.g('switch', '-q', '-c', 'feature/hours');
    closeHomeDbs();
    hook(sb, 'post-tool-use', { tool_name: 'Write', tool_input: { file_path: path.join(r.root, 'app', 'Hours.php') } }, r.root);
    assert.equal(loadFeature(r.root, ITEM).base?.head, 'feature/hours');
  });
});
