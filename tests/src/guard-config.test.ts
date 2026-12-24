// Guard rules per project: Deir's generic defaults, a project's own guard: block (protected branches,
// rules switched on or off, extra patterns), "deir guard set|show", the hook reading the block, a
// session in a sibling worktree, and the project overview the dashboard shows.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { decideToolCall, describeGuard, guardPolicy, loadProject, projectGuard, saveProject, setProjectGuard } from '@deir/core';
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
    ['git push --force origin feat/nav', ON_FEATURE, /force-push; Deir's default/],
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

describe("guard: this computer's rules on top of the team's", () => {
  const publish = { pattern: String.raw`\bnpm\s+publish\b`, why: 'publishing a package' };
  const both = guardPolicy({ protected_branches: ['main'], block: ['pr-merge'], allow: ['deploy'] }, { protected_branches: ['develop'], block: ['stash', 'pr-merge'], extra: [publish] });
  it('adds branches, rules and refusals, and each refusal names the file that set it', () => {
    const refused: [string, string, RegExp][] = [
      ['git commit -m x', ON_MAIN, /main is set in \.deir\/project\.yaml/],
      ['git commit -m x', ON_DEVELOP, /develop is set on this computer in \.deir\/local\.yaml/],
      ['git push origin develop', ON_FEATURE, /develop is set on this computer in \.deir\/local\.yaml/],
      ['git stash', ON_FEATURE, /rule stash; set on this computer in \.deir\/local\.yaml/],
      ['gh pr merge 3', ON_FEATURE, /rule pr-merge; set in \.deir\/project\.yaml/],
      ['npm publish', ON_FEATURE, /this computer's own guard rule/],
      ['git reset --hard', ON_FEATURE, /rule reset-hard; Deir's default/],
      ['git clean -fdx', ON_FEATURE, /files git ignores/],
    ];
    for (const [cmd, cwd, why] of refused) assert.match(check(cmd, cwd, both) ?? '', why, cmd);
    assert.equal(check('npx wrangler deploy', ON_FEATURE, both), null, 'the team allowed deploys');
  });
  it("never loosens the team's rules or Deir's defaults", () => {
    const local = { protected_branches: [], allow: ['stash', 'force-push', 'deploy'] };
    for (const team of [undefined, { protected_branches: ['main'], block: ['stash'] }]) {
      const p = guardPolicy(team, local);
      assert.match(check('git commit -m x', ON_MAIN, p) ?? '', /committing on main/);
      assert.match(check('git push --force origin feat/nav', ON_FEATURE, p) ?? '', /force-push/);
      assert.match(check('npx wrangler deploy', ON_FEATURE, p) ?? '', /deploy/);
      if (team) assert.match(check('git stash', ON_FEATURE, p) ?? '', /stash/);
    }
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

describe("guard: a team's committed rules and this computer's file", () => {
  let sb: Sandbox;
  let repo: string;
  let worktree: string;
  let localFile: string;
  const run = (command: string, cwd: string) => hook(sb, 'pre-tool-use', { tool_name: 'Bash', tool_input: { command } }, cwd);
  const set = (...args: string[]) => deir(sb, ['guard', 'set', ...args], { cwd: repo });
  before(() => {
    sb = sandbox();
    repo = initProject(sb);
    localFile = path.join(repo, '.deir', 'local.yaml');
    git(sb, repo, ['add', '.deir/project.yaml', '.deir/.gitignore']);
    git(sb, repo, ['commit', '-q', '--no-verify', '-m', 'Deir']);
    worktree = path.join(sb.dir, 'repo-nav');
    git(sb, repo, ['worktree', 'add', '-q', '-b', 'feat/nav', worktree]);
  });
  after(() => sb.cleanup());

  it('writes stricter rules for this computer only, for every worktree, and says who set each rule', () => {
    const r = set('--local', '--protect', 'develop', '--block', 'stash');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /develop \(this computer\)/);
    assert.match(r.stdout, /blocked {2}stash .*\[this computer\]/);
    assert.match(r.stdout, /blocked {2}deploy .*\[Deir's default\]/);
    assert.equal(loadProject(repo).guard, undefined, 'the shared file is untouched');
    assert.doesNotMatch(git(sb, repo, ['status', '--porcelain', '-uall']).stdout, /local\.yaml|project\.yaml/, 'git never gets the local file');
    assert.ok(fs.existsSync(path.join(worktree, '.deir', 'project.yaml')), 'the worktree has the committed file');
    assert.match(run('git stash', worktree).stderr, /set on this computer/);
    // Any command that saves the project keeps the local rules, also from a worktree.
    saveProject(loadProject(repo));
    saveProject(loadProject(worktree));
    assert.equal(run('git stash', repo).status, 2);
  });

  it("refuses to loosen a rule with --local, and takes back only this computer's own", () => {
    const cases: [string[], RegExp][] = [
      [['--allow', 'force-push'], /force-push stays blocked \(Deir's default\).*only be stricter/],
      [['--protect', 'none'], /main, master stay protected/],
      [['--block', 'rm-rf'], /unknown rule "rm-rf"/],
    ];
    const before = fs.readFileSync(localFile, 'utf8');
    for (const [args, why] of cases) {
      const r = set('--local', ...args);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.match(r.stderr, why);
    }
    const agent = deir(sb, ['guard', 'set', '--local', '--reset'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(agent.status, 3);
    assert.equal(fs.readFileSync(localFile, 'utf8'), before);
    assert.equal(set('--local', '--allow', 'stash').status, 0);
    assert.equal(run('git stash', repo).status, 0);
    assert.equal(set('--local', '--reset').status, 0);
    assert.ok(!fs.existsSync(localFile));
  });

  it('follows shared rules as soon as they are pulled', () => {
    assert.equal(run('gh pr merge 3', worktree).status, 0);
    assert.equal(set('--block', 'pr-merge').status, 0);
    git(sb, repo, ['commit', '-q', '--no-verify', '-am', 'Shared guard rules']);
    git(sb, worktree, ['merge', '-q', 'main']);
    assert.match(run('gh pr merge 3', worktree).stderr, /pr-merge; set in \.deir\/project\.yaml/);
  });

  it('fails closed on a mistake in .deir/local.yaml, naming that file, and never drops it', () => {
    const mistakes: [string, RegExp][] = [
      ['guard:\n  block: [rm-rf]\n', /\.deir\/local\.yaml, guard: unknown rule "rm-rf"/],
      ['guard:\n  block: stash\n', /\.deir\/local\.yaml, guard: block must be a list/],
      ['guard:\n  blocks: [stash]\n', /\.deir\/local\.yaml, guard: unknown key "blocks"/],
      ['guard: strict\n', /\.deir\/local\.yaml, guard: must be a block/],
      ['just text\n', /\.deir\/local\.yaml is not a list of settings/],
      ['guard: [\n', /\.deir\/local\.yaml cannot be read/],
    ];
    try {
      for (const [text, why] of mistakes) {
        fs.writeFileSync(localFile, text);
        for (const cwd of [repo, worktree]) {
          const r = run('git status', cwd);
          assert.equal(r.status, 2, text);
          assert.match(r.stderr, why);
        }
      }
      assert.throws(() => projectGuard(loadProject(repo)), /local\.yaml/);
    } finally {
      fs.rmSync(localFile, { force: true });
    }
  });

  it('refuses a write through a link to the file or a path relative to the session', (t) => {
    const write = (file_path: string, cwd: string) => decideToolCall({ tool_name: 'Write', cwd, tool_input: { file_path } });
    assert.match(write('local.yaml', path.join(repo, '.deir')) ?? '', /only deir writes/);
    try {
      fs.symlinkSync(path.join(repo, '.deir'), path.join(repo, 'notes'), 'junction');
    } catch {
      return t.skip('links are not allowed here');
    }
    assert.match(write(path.join(repo, 'notes', 'local.yaml'), repo) ?? '', /only deir writes/);
    fs.rmSync(path.join(repo, 'notes'));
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
    fs.writeFileSync(path.join(repo, '.deir', 'local.yaml'), 'guard:\n  protected_branches: [release]\n  allow: [stash]\n');
    const mine = await get();
    assert.deepEqual(mine.branch_sources, { develop: 'project', main: 'project', release: 'local' });
    assert.deepEqual(mine.rules.filter((r) => r.source !== 'default').map((r) => [r.id, r.on, r.source]), [['stash', true, 'project']]);
    assert.deepEqual(mine.ignored, ['stash']);
  });
});
