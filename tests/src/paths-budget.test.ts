// Project paths on every OS (pure functions; no Windows machine needed) and budgets in workspace files
// and the office API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import {
  budgetProblems, describeBudget, importWorkspace, isAbsoluteAnyOs, listProjects, loadCompany, loadWorkspaceFile, parseBudgetPolicy, parseProjectPath,
  parseWorkspace, realPath, registerWorktree, resolveProjectPath, samePath, windowsToWsl, worktreeFor, wslToWindows,
} from '@deir/core';
import { deir, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('paths on every OS', () => {
  it('parses Windows paths with backslashes or forward slashes', () => {
    for (const given of ['C:\\Users\\Sam\\code\\site', 'C:/Users/Sam/code/site', 'c:\\Users\\Sam\\code\\site\\', '"C:\\Users\\Sam\\code\\x\\..\\site"']) {
      const p = parseProjectPath(given);
      assert.equal(p.style, 'windows', given);
      assert.equal(p.drive, 'C', given);
      assert.equal(p.normalized, 'C:/Users/Sam/code/site', given);
    }
    assert.equal(parseProjectPath('D:\\').normalized, 'D:/');
  });

  it('parses UNC, WSL, macOS and Linux paths', () => {
    assert.deepEqual([parseProjectPath('\\\\server\\share\\site').style, parseProjectPath('\\\\server\\share\\site').normalized], ['unc', '//server/share/site']);
    const wsl = parseProjectPath('/mnt/c/Users/Sam/code/site/');
    assert.deepEqual([wsl.style, wsl.drive, wsl.normalized], ['wsl', 'C', '/mnt/c/Users/Sam/code/site']);
    assert.deepEqual([parseProjectPath('/Users/sam/site').style, parseProjectPath('/home/sam/./site/').normalized], ['posix', '/home/sam/site']);
    assert.equal(parseProjectPath('./site').style, 'relative');
    assert.ok(isAbsoluteAnyOs('C:\\x') && isAbsoluteAnyOs('/mnt/d/x') && isAbsoluteAnyOs('/home/x') && !isAbsoluteAnyOs('x/y'));
  });

  it('translates between Windows and WSL, and resolves for the machine it runs on', () => {
    assert.equal(windowsToWsl('C:\\Users\\Sam\\site'), '/mnt/c/Users/Sam/site');
    assert.equal(wslToWindows('/mnt/d/work/site'), 'D:\\work\\site');
    assert.equal(resolveProjectPath('C:\\Users\\Sam\\site', { host: 'wsl' }), '/mnt/c/Users/Sam/site');
    assert.equal(resolveProjectPath('/mnt/c/Users/Sam/site', { host: 'windows' }), 'C:\\Users\\Sam\\site');
    assert.equal(resolveProjectPath('C:/Users/Sam/site', { host: 'windows' }), 'C:\\Users\\Sam\\site');
    assert.equal(resolveProjectPath('C:\\Users\\Sam\\site', { host: 'posix' }), 'C:/Users/Sam/site', 'kept: it cannot exist here');
    assert.equal(resolveProjectPath('~/code/site', { host: 'posix', homeDir: '/home/sam' }), '/home/sam/code/site');
    assert.equal(resolveProjectPath('../site', { host: 'posix', baseDir: '/home/sam/ws' }), '/home/sam/site');
    assert.equal(resolveProjectPath('..\\site', { host: 'windows', baseDir: 'C:\\ws\\files' }), 'C:\\ws\\site');
  });

  it('compares paths across forms', () => {
    assert.ok(samePath('C:\\Users\\A\\site', 'c:/users/a/site/'));
    assert.ok(samePath('C:\\Users\\A\\site', '/mnt/c/Users/A/site'));
    assert.ok(!samePath('/home/a/site', '/home/a/Site'));
  });

  // CI found this: on macOS the temp folder /var/... is really /private/var/..., on Windows a short name like
  // RUNNER~1 is really runneradmin, and git and process.cwd() give the real one. A link reproduces it here.
  it('finds a worktree registered through a link from its real path, and the other way round', () => {
    // A sandbox DEIR_HOME: the worktree list lives in its database, never in the real one.
    const sb = sandbox();
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-realpath-'));
    try {
      const real = path.join(base, 'real');
      fs.mkdirSync(path.join(real, 'wt', 'app'), { recursive: true });
      const link = path.join(base, 'link');
      fs.symlinkSync(real, link, 'junction');
      assert.equal(realPath(path.join(link, 'wt')), realPath(path.join(real, 'wt')));
      assert.equal(realPath(path.join(link, 'not-yet', 'x')), path.join(realPath(real), 'not-yet', 'x'), 'a missing tail stays');
      const root = path.join(base, 'project');
      fs.mkdirSync(root);
      registerWorktree(root, { path: path.join(link, 'wt'), feature: 'checkout', branch: 'deir/checkout' });
      assert.equal(worktreeFor(root, path.join(real, 'wt', 'app'))?.feature, 'checkout', 'real cwd, linked registration');
      assert.equal(worktreeFor(root, path.join(link, 'wt'))?.feature, 'checkout', 'linked cwd');
      assert.equal(worktreeFor(root, path.join(real, 'wt-other')), undefined, 'a sibling with the same prefix is not inside');
    } finally {
      sb.cleanup();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('workspace files: Windows paths and budgets', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  const ws = `organizations:
  - id: northwind
    name: Northwind
    budget: { mode: limited, monthly_usd: 200, daily_usd: 20 }
    projects:
      - id: northwind-web
        status: new
        repo: { url: https://git.example.com/k/northwind-web, path: 'C:\\Users\\Sam\\code\\northwind-web' }
        budget: { mode: limited, monthly_usd: 30 }
      - id: willow-web
        repo: { path: /mnt/d/work/willow-web }
`;

  it('keeps a Windows path as given with its normalized form, and imports budgets', () => {
    const dir = path.join(sb.dir, 'ws');
    writeFiles(dir, { 'workspace.yaml': ws });
    const parsed = loadWorkspaceFile(path.join(dir, 'workspace.yaml'));
    const r = importWorkspace(parsed, sb.deirHome);
    assert.deepEqual(r.projects.map((p) => p.status), ['new', 'active']);
    const [web, willow] = listProjects('northwind', sb.deirHome);
    assert.equal(web?.path, 'C:\\Users\\Sam\\code\\northwind-web', 'stored as given');
    assert.equal(web?.path_normalized, 'C:/Users/Sam/code/northwind-web');
    assert.equal(web?.cloned, false);
    assert.deepEqual(web?.budget, { mode: 'limited', monthly_usd: 30 });
    assert.equal(willow?.path, '/mnt/d/work/willow-web', 'not resolved against the file folder');
    assert.deepEqual(loadCompany('northwind', sb.deirHome).budget, { mode: 'limited', monthly_usd: 200, daily_usd: 20 });
    const second = importWorkspace(parsed, sb.deirHome);
    assert.deepEqual([...second.organizations.map((o) => o.change), ...second.projects.map((p) => p.change)], ['unchanged', 'unchanged', 'unchanged']);
  });

  it('refuses a bad budget and changes nothing', () => {
    assert.throws(() => parseWorkspace({ organizations: [{ id: 'x', budget: { mode: 'limited' } }] }), /needs monthly_usd/);
    assert.throws(() => parseWorkspace({ organizations: [{ id: 'x', projects: [{ id: 'p', budget: { mode: 'sometimes' } }] }] }), /unlimited or limited/);
  });

  it('budget policies: unlimited by default; old daily keys are reported, not enforced', () => {
    assert.deepEqual(parseBudgetPolicy(undefined), { policy: { mode: 'unlimited' }, legacy: false });
    assert.deepEqual(parseBudgetPolicy({ per_project_daily_usd: 15 }), { policy: { mode: 'unlimited' }, legacy: true });
    assert.equal(describeBudget(parseBudgetPolicy({ mode: 'limited', monthly_usd: 50, daily_usd: 5, per_agent: { daily_usd: 2 } }).policy), 'limited: $50/month, $5/day; per agent $2/day');
    assert.deepEqual(budgetProblems({ mode: 'limited', monthly_usd: 0 }), ['a limited budget needs monthly_usd (a number above 0)', 'budget.monthly_usd must be a number above 0']);
    assert.deepEqual(budgetProblems({ mode: 'unlimited' }), []);
  });
});

describe('office: budgets', () => {
  let sb: Sandbox;
  const token = 'local-token-0123456789';
  before(() => {
    sb = sandbox();
    initProject(sb);
  });
  after(() => sb.cleanup());

  const headers = { 'x-deir-token': token, 'content-type': 'application/json' };

  it('reports "unlimited" by default and sets budgets for the organization and a project', async () => {
    const app = officeApp({ home: sb.deirHome, token });
    const before = (await (await app.request('http://127.0.0.1/api/budget', { headers })).json()) as { organizations: { summary: string }[]; projects: { summary: string; ok: boolean }[] };
    assert.equal(before.organizations[0]?.summary, 'unlimited');
    assert.deepEqual([before.projects[0]?.summary, before.projects[0]?.ok], ['unlimited', true]);
    const bad = await app.request('http://127.0.0.1/api/companies/northwind/budget', { method: 'PUT', headers, body: JSON.stringify({ mode: 'limited' }) });
    assert.equal(bad.status, 400);
    const org = await app.request('http://127.0.0.1/api/companies/northwind/budget', { method: 'PUT', headers, body: JSON.stringify({ mode: 'limited', monthly_usd: 100 }) });
    assert.equal(org.status, 200);
    const proj = await app.request('http://127.0.0.1/api/companies/northwind/projects/willow-studio/budget', { method: 'PUT', headers, body: JSON.stringify({ mode: 'limited', monthly_usd: 40, daily_usd: 4 }) });
    assert.equal(proj.status, 200);
    const after = (await (await app.request('http://127.0.0.1/api/budget', { headers })).json()) as { organizations: { summary: string }[]; projects: { summary: string }[] };
    assert.equal(after.organizations[0]?.summary, 'limited: $100/month');
    assert.equal(after.projects[0]?.summary, 'limited: $40/month, $4/day');
    assert.match(deir(sb, ['budget'], { cwd: path.join(sb.dir, 'repo') }).stdout, /project willow-studio: .*limited \(\$40\/month, \$4\/day/);
    const del = await app.request('http://127.0.0.1/api/companies/northwind/projects/willow-studio/budget', { method: 'DELETE', headers });
    assert.equal(del.status, 200);
    assert.ok(!fs.readFileSync(path.join(sb.deirHome, 'companies', 'northwind', 'projects.yaml'), 'utf8').includes('monthly_usd: 40'));
  });
});
