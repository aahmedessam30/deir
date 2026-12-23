import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { decideToolCall, gitBranchAt, gitPushBranchAt, guardPolicy } from '@deir/core';

// Made-up checkouts: the repo root sits on develop, a sibling worktree on a feature branch.
const ROOT = path.resolve('/work/northwind-api');
const WORKTREE = path.resolve('/work/northwind-api-sf');
const MAIN = path.resolve('/work/northwind-main');
const BRANCHES = new Map([
  [ROOT, 'develop'],
  [WORKTREE, 'feat/support-nav'],
  [MAIN, 'main'],
]);
const branchAt = (dir: string) => BRANCHES.get(dir) ?? null;
/** The path as a Bash command writes it (`\\` is an escape there). */
const sh = (p: string) => p.replace(/\\/g, '/');

// Where a push with no refspec goes (@{push}): a feature branch made from origin/develop may still track it.
const TRACKS_DEVELOP = path.resolve('/work/northwind-api-old');
BRANCHES.set(TRACKS_DEVELOP, 'feat/old');
BRANCHES.set(path.join(ROOT, '.git'), 'develop'); // git reads the branch inside a .git directory too
const PUSHES = new Map([
  [WORKTREE, 'feat/support-nav'],
  [TRACKS_DEVELOP, 'develop'],
  [ROOT, 'develop'],
  [MAIN, 'main'],
]);
const pushBranchAt = (dir: string) => PUSHES.get(dir) ?? null;

// A team project that protects develop and main and turns stash and pr-merge on (its guard: block).
const TEAM = guardPolicy({ protected_branches: ['develop', 'main'], block: ['stash', 'pr-merge'] });
const run = (command: string, cwd: string, tool = 'Bash') =>
  decideToolCall({ tool_name: tool, cwd, tool_input: { command } }, { branchAt, pushBranchAt, policy: TEAM });

describe('guard: merge, commit and push by target branch', () => {
  const allowed: [string, string][] = [
    ['git merge origin/develop', WORKTREE],
    ['git merge --no-edit origin/develop', WORKTREE],
    ['git pull origin develop', WORKTREE],
    ['git commit -m "feat: nav"', WORKTREE],
    ['git push -u origin feat/support-nav', WORKTREE],
    ['git push', WORKTREE],
    [`git -C ${sh(WORKTREE)} merge origin/develop`, ROOT],
    [`git -C ${sh(WORKTREE)} commit -m "fix: x"`, ROOT],
    [`cd ${sh(WORKTREE)} && git merge origin/develop`, ROOT],
    [`git push origin feat/support-nav`, ROOT],
    ['git pull --ff-only', ROOT],
    ['git checkout -b fix/x origin/develop && git commit -m "fix: x"', ROOT],
    ['git merge-base develop HEAD', ROOT],
    ['git merge-tree develop feat/support-nav', MAIN],
    ['git merge-base main HEAD', MAIN],
    ['git commit -m "$(cat <<\'EOF\'\nfeat: nav\nEOF\n)"', WORKTREE],
    // The session sits at the repo root (on develop) and works in the sibling worktree.
    ['git add -- app/A.php tests/B.php; git commit -F msg.txt -- app/A.php tests/B.php', WORKTREE],
    [`git add -- app/A.php; git -C ${sh(WORKTREE)} commit -F msg.txt -- app/A.php`, ROOT],
    [`cd ${sh(WORKTREE)} && git add -- app/A.php; git commit -F msg.txt -- app/A.php; git push`, ROOT],
    [`cd "${WORKTREE}" && git commit -m x`, ROOT],
    [`git -C ${sh(WORKTREE)} push`, ROOT],
    [
      `cd ${sh(WORKTREE)} && files=$(git diff --name-only) && php vendor/bin/pint $files | head; git diff --stat | tail -1; ` +
        `S="/tmp/s"; printf '%b\\n' "fix(support): refuse statement links\\n\\nso a git push cannot drift" > $S/m.txt && ` +
        'git add -- $files && git commit -q -F $S/m.txt -- $files && git log --oneline -1',
      ROOT,
    ],
  ];

  // Real command shapes from sessions: the credential helper flags, wrappers, line variables, chains.
  const HELPER = `-c credential.helper= -c credential.helper='!gh auth git-credential'`;
  const shapes: [string, string][] = [
    [`timeout 120 git ${HELPER} push -q origin feat/support-nav`, WORKTREE],
    [`cd ${sh(WORKTREE)} && timeout 120 git ${HELPER} push -q origin feat/support-nav; echo "exit $?"`, ROOT],
    [`timeout 180 git ${HELPER} push -u origin feat/support-nav 2>&1 | tail -4`, WORKTREE],
    [`git ${HELPER} push --set-upstream origin HEAD:feat/support-nav`, WORKTREE],
    [`MSYS_NO_PATHCONV=1 timeout -s KILL 60 git ${HELPER} push`, WORKTREE],
    [`env GIT_TERMINAL_PROMPT=0 git push origin feat/support-nav`, WORKTREE],
    [`nohup git --no-pager push origin feat/support-nav`, WORKTREE],
    [
      `git add -- a.php && git commit -q -F m.txt -- a.php && git pull --no-rebase -q && timeout 120 git ${HELPER} push origin feat/support-nav`,
      WORKTREE,
    ],
    [`W=${sh(WORKTREE)}; M=/tmp/m.txt; git -C $W add -- a.php && git -C "$W" commit -q -F "$M"`, ROOT],
    [`S=/tmp/s && cd ${sh(WORKTREE)} && printf 'x\\n' > $S/m.txt && git commit -q -F $S/m.txt`, ROOT],
    [`git --git-dir=${sh(WORKTREE)} --work-tree=${sh(WORKTREE)} commit -m x`, ROOT],
    ['git tag -a v2.0.0 -m v2.0.0 && timeout 120 git push origin refs/tags/v2.0.0 && echo "$(git rev-parse v2.0.0^{commit})"', MAIN],
    ['sh scripts/sync.sh; git commit -m x', WORKTREE],
    ['c() { printf \'%s\\n\' "$1" > m.txt; shift; git add -- "$@" && git commit -q -F m.txt -- "$@"; }; c "fix: a staged git rm was committed" a.php', WORKTREE],
  ];
  it('allows merge, commit and push that land on a feature branch, in the command shapes sessions use', () => {
    for (const [cmd, cwd] of [...allowed, ...shapes]) assert.equal(run(cmd, cwd), null, `on ${BRANCHES.get(cwd)}: ${cmd}`);
  });
  it('reads PowerShell variables, paths with backslashes and ; chains', () => {
    assert.equal(run(`$W = "${WORKTREE}"; git -C $W add -- a.php; git -C $W commit -F m.txt -- a.php`, ROOT, 'PowerShell'), null);
    assert.match(run(`$W = "${ROOT}"; git -C $W commit -F m.txt`, WORKTREE, 'PowerShell') ?? '', /committing on develop/);
    assert.equal(run(`git -C ${WORKTREE} merge origin/develop`, ROOT, 'PowerShell'), null);
    assert.equal(run(`Set-Location ${WORKTREE}; git add -- app\\A.php; git commit -F msg.txt -- app\\A.php`, ROOT, 'PowerShell'), null);
    assert.equal(run(`git -C ${WORKTREE} add -- app\\A.php; git -C ${WORKTREE} commit -F msg.txt -- app\\A.php`, ROOT, 'PowerShell'), null);
    assert.match(run(`Set-Location ${ROOT}; git commit -m x`, WORKTREE, 'PowerShell') ?? '', /committing on develop/);
  });

  const refused: [string, string, RegExp][] = [
    [`timeout 120 git ${HELPER} push -q origin develop`, WORKTREE, /pushing to develop/],
    [`timeout 120 git ${HELPER} push -q origin HEAD:main`, WORKTREE, /pushing to main/],
    [`timeout 120 git ${HELPER} push -q`, TRACKS_DEVELOP, /pushing to develop/],
    [`git add -- a.php && git commit -q -F m.txt && git pull --no-rebase -q && timeout 120 git ${HELPER} push origin develop`, WORKTREE, /develop/],
    [`W=${sh(ROOT)}; git -C $W merge feat/support-nav`, WORKTREE, /merging into develop/],
    [`git --git-dir=${sh(ROOT)}/.git commit -m x`, WORKTREE, /committing on develop/],
    ['GIT_DIR=/elsewhere git commit -m x', WORKTREE, /could not be resolved/],
    ['git -c alias.ci=commit ci -m x', WORKTREE, /could not be resolved/],
    ['git -C $UNSET commit -m x', WORKTREE, /could not be resolved/],
    ['files=$(cd /elsewhere && pwd) && cd $files && git commit -m x', WORKTREE, /could not be resolved/],
    ['git merge feat/support-nav', ROOT, /merging into develop .*northwind-api, on develop/],
    ['git merge origin/develop', MAIN, /merging into main/],
    ['git pull origin develop', ROOT, /merging into develop/],
    ['git commit -m "x"', ROOT, /committing on develop/],
    ['git commit -m "x"', MAIN, /committing on main/],
    ['git push', ROOT, /pushing to develop/],
    ['git push origin HEAD', MAIN, /pushing to main/],
    ['git push origin feat/support-nav:develop', WORKTREE, /develop/],
    [`git -C ${sh(ROOT)} merge feat/support-nav`, WORKTREE, /merging into develop/],
    [`cd ${sh(ROOT)} && git commit -m x`, WORKTREE, /committing on develop/],
    ['git switch develop && git merge feat/support-nav', WORKTREE, /merging into develop/],
    ['git -C $DIR commit -m x', WORKTREE, /could not be resolved/],
    ['bash -c "git merge x"', WORKTREE, /could not be resolved/],
    ["cat <<'EOF' | bash\ngit commit -m x\nEOF", WORKTREE, /could not be resolved/],
    ['git push', TRACKS_DEVELOP, /pushing to develop .*on feat\/old/],
    ['git push origin', TRACKS_DEVELOP, /pushing to develop/],
    ['git commit -m x', path.resolve('/work/not-a-repo'), /could not be resolved/],
    [`git add -- a.php; git -C ${sh(MAIN)} commit -F m.txt -- a.php`, WORKTREE, /committing on main/],
  ];
  it('refuses merge, commit and push into a protected branch, and commands whose target cannot be resolved', () => {
    for (const [cmd, cwd, why] of refused) {
      const label = `on ${BRANCHES.get(cwd)}: ${cmd}`;
      const reason = run(cmd, cwd);
      assert.ok(reason, `expected a refusal ${label}`);
      assert.match(reason, why, label);
      assert.match(reason, /pull request/, `names the rule ${label}`);
    }
  });

  const destructive: [string, RegExp][] = [
    ['git push --force origin feat/support-nav', /force push/],
    ['git push --force-with-lease', /force push/],
    ['git reset --hard origin/develop', /reset --hard/],
    [`git -C ${sh(WORKTREE)} reset --hard`, /reset --hard/],
    ['git checkout -- src/app.ts', /discarding changes/],
    ['git restore src/app.ts', /restore/],
    ['git stash', /stash/],
    ['git stash pop', /stash/],
    ['gh pr merge 12 --merge', /merging a pull request/],
  ];
  it('still refuses destructive commands on a feature branch, but allows git stash list and git restore --staged', () => {
    for (const [cmd, why] of destructive) assert.match(run(cmd, WORKTREE) ?? '', why, cmd);
    assert.equal(run('git stash list', WORKTREE), null);
    assert.equal(run('git restore --staged src/app.ts', WORKTREE), null);
  });
});

describe('guard: the branch is read from git', () => {
  it('reads the checked-out branch, and null outside a repository', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-guard-'));
    try {
      execFileSync('git', ['init', '-q', '-b', 'feat/x', dir]);
      assert.equal(gitBranchAt(dir), 'feat/x', 'a new repository with no commit yet');
      const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args]);
      git('-c', 'user.name=Sam Carter', '-c', 'user.email=sam@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
      assert.equal(gitBranchAt(dir), 'feat/x');
      assert.equal(gitBranchAt(path.join(dir, '.git')), 'feat/x', 'read inside the .git directory (--git-dir)');
      git('checkout', '-q', '--detach');
      assert.equal(gitBranchAt(dir), 'HEAD', 'detached');
      git('checkout', '-q', 'feat/x');
      assert.equal(gitPushBranchAt(dir), null, 'no upstream: git has no push target');
      git('remote', 'add', 'origin', 'https://example.com/northwind.git');
      git('config', 'branch.feat/x.remote', 'origin');
      git('config', 'branch.feat/x.merge', 'refs/heads/develop');
      git('config', 'push.default', 'upstream');
      git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
      assert.equal(gitPushBranchAt(dir), 'develop');
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-guard-none-'));
      assert.equal(gitBranchAt(path.join(outside, 'missing')), null);
      fs.rmSync(outside, { recursive: true, force: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
