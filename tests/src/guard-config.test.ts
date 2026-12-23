// Guard rules per project: Deir's generic defaults, a project's own guard: block (protected branches,
// rules switched on or off, extra patterns), "deir guard set|show", the hook reading the block, a
// session in a sibling worktree, and the project overview the dashboard shows.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { decideToolCall, describeGuard, guardPolicy, loadProject, setProjectGuard } from '@deir/core';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { deir, git, hook, initProject, sandbox, type Sandbox } from './helpers.js';

// Made-up checkouts and the branch each one is on.
const ON_MAIN = path.resolve('/work/willow-studio');
const ON_DEVELOP = path.resolve('/work/willow-studio-dev');
const ON_FEATURE = path.resolve('/work/willow-studio-nav');
const BRANCHES = new Map([
  [ON_MAIN, 'main'],
  [ON_DEVELOP, 'develop'],
  [ON_FEATURE, 'feat/nav'],
]);
const branchAt = (dir: string) => BRANCHES.get(dir) ?? null;
const pushBranchAt = branchAt;
const sh = (p: string) => p.replace(/\\/g, '/');

const check = (command: string, cwd: string, policy = guardPolicy(undefined), tool = 'Bash') =>
  decideToolCall({ tool_name: tool, cwd, tool_input: { command } }, { branchAt, pushBranchAt, policy });

describe("guard: Deir's default rules", () => {
  const refused: [string, string, RegExp][] = [
    ['git push --force origin feat/nav', ON_FEATURE, /force push .*guard rule force-push; Deir's default/],
    ['git reset --hard origin/main', ON_FEATURE, /reset --hard .*reset-hard/],
    ['git checkout -- src/app.ts', ON_FEATURE, /discarding changes .*discard/],
    ['git restore src/app.ts', ON_FEATURE, /discard/],
    ['git clean -fd', ON_FEATURE, /discard/],
    ['npx wrangler deploy', ON_FEATURE, /deploy .*guard rule deploy/],
    ['git commit -m x', ON_MAIN, /committing on main .*main and master change only through a pull request; Deir's default/],
    ['git push origin main', ON_FEATURE, /protected branch/],
    ['git push origin HEAD:master', ON_FEATURE, /protected branch/],
    [`cd ${sh(ON_MAIN)} && git commit -m x`, ON_FEATURE, /committing on main/],
    [`git -C ${sh(ON_MAIN)} merge feat/nav`, ON_FEATURE, /merging into main/],
    [`$W = "${ON_MAIN}"; git -C $W commit -m x`, ON_FEATURE, /committing on main/],
  ];
  it('refuses destructive commands and changes to main or master, naming the default rule', () => {
    for (const [cmd, cwd, why] of refused) assert.match(check(cmd, cwd, undefined, cmd.startsWith('$W') ? 'PowerShell' : 'Bash') ?? '', why, cmd);
  });
  const allowed: [string, string][] = [
    ['git commit -m x', ON_DEVELOP],
    ['git merge feat/nav', ON_DEVELOP],
    ['git push origin develop', ON_FEATURE],
    ['git stash', ON_FEATURE],
    ['gh pr merge 12 --squash', ON_FEATURE],
    ['git merge-base main HEAD', ON_MAIN],
    ['git add -- a.php; git commit -F m.txt -- a.php', ON_FEATURE],
    [`cd ${sh(ON_FEATURE)} && files=$(git diff --name-only) && git add -- $files && git commit -q -F m.txt -- $files`, ON_MAIN],
  ];
  it('allows work on develop and feature branches, stash and pull request merges', () => {
    for (const [cmd, cwd] of allowed) assert.equal(check(cmd, cwd), null, `${cmd} (on ${BRANCHES.get(cwd)})`);
  });
});

describe('guard: a project with its own rules', () => {
  const team = guardPolicy({
    protected_branches: ['develop', 'main'],
    block: ['stash', 'pr-merge'],
    allow: ['deploy'],
    extra: [{ pattern: String.raw`\bnpm\s+publish\b`, why: 'publishing a package (the release job publishes)' }],
  });
  const refused: [string, string, RegExp][] = [
    ['git commit -m x', ON_DEVELOP, /committing on develop .*develop and main change only through a pull request; set in \.deir\/project\.yaml/],
    ['timeout 120 git -c credential.helper= -c credential.helper=\'!gh auth git-credential\' push -q origin develop', ON_FEATURE, /pushing to develop/],
    ['git stash', ON_FEATURE, /stash .*guard rule stash; set in \.deir\/project\.yaml/],
    ['gh pr merge 12 --squash', ON_FEATURE, /merging a pull request .*pr-merge/],
    ['npm publish --access public', ON_FEATURE, /publishing a package .*the project's own guard rule/],
    ['git push --force origin feat/nav', ON_FEATURE, /force-push/],
  ];
  it("refuses what the project's rules block, naming .deir/project.yaml as the source", () => {
    for (const [cmd, cwd, why] of refused) assert.match(check(cmd, cwd, team) ?? '', why, cmd);
  });
  const allowed: [string, string][] = [
    ['npx wrangler deploy', ON_FEATURE],
    ['git commit -m x', ON_FEATURE],
    [`cd ${sh(ON_FEATURE)} && git merge origin/develop`, ON_DEVELOP],
    ['git stash list', ON_FEATURE],
  ];
  it('allows what the project switched off or does not protect', () => {
    for (const [cmd, cwd] of allowed) assert.equal(check(cmd, cwd, team), null, `${cmd} (on ${BRANCHES.get(cwd)})`);
  });
  it("protects no branch with protected_branches: [] and keeps the other rules and Deir's own rules whatever the project allows", () => {
    const none = guardPolicy({ protected_branches: [] });
    assert.equal(check('git commit -m x', ON_MAIN, none), null);
    assert.equal(check('git push origin main', ON_FEATURE, none), null);
    assert.match(check('git push --force origin main', ON_FEATURE, none) ?? '', /force-push/);
    // Deir's own rules stay whatever the project allows.
    const loose = guardPolicy({ protected_branches: [], allow: ['force-push', 'reset-hard', 'discard', 'deploy'] });
    assert.match(check('cat .env', ON_FEATURE, loose) ?? '', /\.env/);
    assert.match(check('git commit --no-verify -m x', ON_FEATURE, loose) ?? '', /no-verify/);
    assert.match(check('deir guard set --allow force-push', ON_FEATURE, loose) ?? '', /deir guard set/);
  });
  it('refuses a guard: block with a mistake', () => {
    assert.throws(() => guardPolicy({ block: ['rm-rf'] }), /unknown rule "rm-rf"/);
    assert.throws(() => guardPolicy({ block: ['stash'], allow: ['stash'] }), /both blocked and allowed/);
    assert.throws(() => guardPolicy({ protected_branches: ['-x'] }), /not a branch name/);
    assert.throws(() => guardPolicy({ extra: [{ pattern: '(', why: 'x' }] }), /not a valid pattern/);
    assert.throws(() => guardPolicy({ extra: [{ pattern: 'x', why: '' }] }), /needs a "why"/);
    assert.match(describeGuard({ block: ['rm-rf'] }).error ?? '', /unknown rule/);
  });
});

describe('guard: deir guard, the hook and a worktree session', () => {
  let sb: Sandbox;
  let repo: string;
  let worktree: string;
  const run = (command: string, cwd: string) => hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command } }, cwd);
  before(() => {
    sb = sandbox();
    repo = initProject(sb); // on main
    git(sb, repo, ['branch', 'develop']);
    worktree = path.join(sb.dir, 'repo-nav');
    git(sb, repo, ['worktree', 'add', '-q', '-b', 'feat/nav', worktree, 'develop']);
  });
  after(() => sb.cleanup());

  it("applies Deir's defaults before the project sets anything, also to a session in a sibling worktree", () => {
    assert.equal(deir(sb, ['guard', 'show', '--json'], { cwd: repo }).stdout.includes('"source": "default"'), true);
    assert.equal(run('git commit -m x', repo).status, 2, 'main is protected by default');
    assert.equal(run('git stash', repo).status, 0, 'stash is allowed by default');
    // A session whose working directory is a sibling worktree is guarded by the main checkout's project.
    assert.ok(!fs.existsSync(path.join(worktree, '.deir', 'project.yaml')), 'the worktree has no project file of its own');
    assert.equal(run('git commit -m x', worktree).status, 0);
    const r = run('git push --force origin feat/nav', worktree);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /force-push/);
    assert.equal(run(`git -C ${sh(repo)} commit -m x`, worktree).status, 2, 'the main checkout is on main');
  });

  it('refuses "deir guard set" from an agent session', () => {
    const r = deir(sb, ['guard', 'set', '--protect', 'none'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(r.status, 3);
    assert.match(r.stderr, /human's decision/);
    assert.equal(loadProject(repo).guard, undefined);
    assert.equal(run('deir guard set --protect none', repo).status, 2, 'the hook refuses it too');
  });

  it('sets the rules and an extra rule from a terminal, the hook follows them, and a mistake is not written', () => {
    const r = deir(sb, ['guard', 'set', '--protect', 'develop,main', '--block', 'stash,pr-merge'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /protected branches: develop, main/);
    assert.deepEqual(loadProject(repo).guard, { protected_branches: ['develop', 'main'], block: ['stash', 'pr-merge'] });
    assert.match(fs.readFileSync(path.join(repo, '.deir', 'project.yaml'), 'utf8'), /guard:/);
    assert.equal(run('git stash', worktree).status, 2);
    assert.equal(run('gh pr merge 3 --merge', worktree).status, 2);
    assert.equal(run('git commit -m x', worktree).status, 0, 'feat/nav is not protected');
    const toDevelop = run('git push origin develop', worktree);
    assert.equal(toDevelop.status, 2);
    assert.match(toDevelop.stderr, /develop and main change only through a pull request; set in \.deir\/project\.yaml/);
    // An extra rule is added; a rule with a mistake is refused without writing it.
    assert.equal(deir(sb, ['guard', 'set', '--extra', String.raw`\bnpm\s+publish\b`, '--why', 'publishing a package'], { cwd: repo }).status, 0);
    assert.match(run('npm publish', worktree).stderr, /publishing a package/);
    const bad = deir(sb, ['guard', 'set', '--block', 'rm-rf'], { cwd: repo });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /unknown rule "rm-rf"/);
    assert.deepEqual(loadProject(repo).guard?.block, ['stash', 'pr-merge']);
  });

  it("fails closed on a guard: block edited by hand with a mistake, deir sync says so, and --reset goes back to Deir's defaults", () => {
    const file = path.join(repo, '.deir', 'project.yaml');
    const good = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, good.replace(/block:\n(\s+)- stash/, 'block:\n$1- rm-rf'));
    try {
      const r = hook(sb, 'pre-tool-use', { tool_name: 'Read', tool_input: { file_path: path.join(repo, 'README.md') } }, repo);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /unknown rule "rm-rf"/);
      assert.match(deir(sb, ['sync'], { cwd: repo }).stdout, /guard: unknown rule "rm-rf"/);
    } finally {
      fs.writeFileSync(file, good);
    }
    assert.equal(deir(sb, ['guard', 'set', '--reset'], { cwd: repo }).status, 0);
    assert.equal(loadProject(repo).guard, undefined);
    assert.equal(run('git stash', worktree).status, 0);
  });
});

describe("guard: the project overview shows the project's rules", () => {
  const token = 'guard-token-0123456789abcdef0123';
  let sb: Sandbox;
  let app: OfficeTestApp;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:' });
  });
  after(() => sb.cleanup());

  it("returns Deir's defaults, then what the project set", async () => {
    const get = async () => {
      const res = await app.request('http://127.0.0.1/api/companies/northwind/projects/willow-studio/overview', { headers: { 'x-deir-token': token } });
      assert.equal(res.status, 200);
      return ((await res.json()) as { guard: ReturnType<typeof describeGuard> }).guard;
    };
    const before = await get();
    assert.equal(before.source, 'default');
    assert.deepEqual(before.protected_branches, ['main', 'master']);
    assert.deepEqual(before.rules.filter((r) => r.on).map((r) => r.id), ['force-push', 'reset-hard', 'discard', 'deploy']);
    setProjectGuard(repo, { protected_branches: ['develop', 'main'], block: ['stash'] });
    const after = await get();
    assert.equal(after.source, 'project');
    assert.deepEqual(after.protected_branches, ['develop', 'main']);
    assert.equal(after.rules.find((r) => r.id === 'stash')?.on, true);
  });
});
