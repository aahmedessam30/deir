// The repo's own skills and flows, project staffing by department (the marketing team), repo links,
// .git/info/exclude, the local certificate, and the office's remembered browser (no token in the URL).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  checkCommand, compareFlows, ensureLocalCert, hostsStatus, installPlan, isLocalDomain, isProtectedPath, loadContext, loadProject, parseStaffIntent, staffedCompany,
  refreshRepoSkills, remoteWebUrl, repoInfo, setHostsEntry, suggestStaff, updateGitExclude, clearGitExclude,
} from '@deir/core';
import { officeApp } from './office-app.js';
import { deir, git, gitRepo, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const SKILL = (name: string, body: string) => `---\nname: ${name}\ndescription: ${body}\n---\n${body}\n`;

describe('the repo has its own skills and flows', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'own-skills', [], { staffed: true });
    writeFiles(repo, {
      '.claude/skills/laravel-actions/SKILL.md': SKILL('laravel-actions', 'Write Laravel action classes the team way.'),
      '.claude/skills/feature-workflow/SKILL.md': SKILL('feature-workflow', 'Branch from develop, Spec Kit, tests, then open the PR to `develop`. Never merge.'),
      '.claude/skills/issue/SKILL.md': SKILL('issue', 'Fix an issue: reproduce, failing test, fix, PR.'),
      '.claude/commands/feature.md': '# Our own feature command\n',
      '.specify/memory/constitution.md': '# Constitution\n',
    });
    git(sb, repo, ['add', '.claude/skills/laravel-actions', '.claude/skills/feature-workflow', '.claude/skills/issue', '.claude/commands/feature.md', '.specify']);
    git(sb, repo, ['commit', '-q', '-m', 'team skills']);
  });
  after(() => sb.cleanup());

  it('finds them, maps them to capabilities and finds the flows', () => {
    const scan = refreshRepoSkills(repo);
    const names = scan.skills.map((s) => s.name);
    for (const n of ['laravel-actions', 'feature-workflow', 'issue']) assert.ok(names.includes(n), n);
    assert.ok(!names.some((n) => n.startsWith('deir-')), "Deir's own files are not the repo's");
    assert.deepEqual(scan.flows.feature, ['feature', 'feature-workflow'], "the team's own /feature command and skill");
    assert.deepEqual(scan.flows.fix, ['issue']);
    assert.ok(scan.tools.speckit);
    assert.ok((scan.covers['backend-build'] ?? []).includes('laravel-actions'));
  });

  it('never overwrites a file Deir did not make (its own copy gets a deir- name), and leaves out of the install plan what the repo covers', () => {
    const r = deir(sb, ['sync', '--no-githooks'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(repo, '.claude/commands/feature.md'), 'utf8'), '# Our own feature command\n');
    assert.ok(fs.existsSync(path.join(repo, '.claude/commands/deir-feature.md')));
    assert.match(r.stdout, /kept your \.claude\/commands\/feature\.md; Deir's copy is \.claude\/commands\/deir-feature\.md/);
    assert.equal(git(sb, repo, ['status', '--porcelain', '--untracked-files=no']).stdout, '', 'no tracked file changed');
    // The install plan leaves out what the repo covers.
    const ctx = loadContext(repo);
    const plan = installPlan(ctx.project, ctx.company, ctx.home);
    assert.ok(!plan.some((i) => i.capabilities.includes('backend-build')), 'backend-build is covered by the repo');
    const install = deir(sb, ['skills', 'install'], { cwd: repo });
    assert.match(install.stdout, /= backend-build: this repo's own laravel-actions/);
  });

  it('compares the flows, and only the human chooses one', () => {
    const ctx = loadContext(repo);
    const rows = compareFlows(repo, ctx.project, refreshRepoSkills(repo));
    const feature = rows.find((r) => r.flow === 'feature');
    assert.ok(feature);
    assert.equal(feature?.mode, 'merge');
    assert.equal(feature?.decided, false);
    // The dashboard words the comparison from these keys in its own language; the terminal keeps the English.
    assert.deepEqual(feature?.repo_facts, [{ key: 'pr_base', value: 'develop' }, { key: 'speckit' }, { key: 'constitution', value: '.specify/memory/constitution.md' }]);
    assert.equal(feature?.repo_strengths[0], 'PRs go to develop, then the human merges');
    assert.equal(feature?.reason_key, 'repo_rules');
    const skill = fs.readFileSync(path.join(repo, '.claude/skills/deir-feature-flow/SKILL.md'), 'utf8');
    assert.match(skill, /feature-workflow/, "the merged flow points at the repo's own skill");
    const agent = deir(sb, ['flow', 'use', 'feature', 'deir'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.notEqual(agent.status, 0, 'an agent cannot choose');
    assert.ok(checkCommand('deir flow use feature repo'));
    const human = deir(sb, ['flow', 'use', 'feature', 'repo'], { cwd: repo });
    assert.equal(human.status, 0, human.stderr);
    assert.equal(loadProject(repo).flows?.feature, 'repo');
    assert.match(human.stdout, /is now This repo's flow only \(repo\)/);
    // The terminal names the modes as the dashboard does; the old "Merge" wording is gone.
    const flowOut = deir(sb, ['flow'], { cwd: repo }).stdout;
    assert.match(flowOut, /Feature flow: repo feature, feature-workflow {2}now: This repo's flow only \(repo\)/);
    assert.match(flowOut, /merge {2}Both together:/);
    assert.doesNotMatch(flowOut, /\bMerge\b/);
    assert.ok(isProtectedPath(path.join(repo, '.deir/repo-skills.json')));
  });
});

describe('staffing: the marketing team and other departments', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'team', [], { staffed: true });
  });
  after(() => sb.cleanup());

  it('suggests staff by stack (a Firebase backend is never a mobile project); keeps marketing off until the human switches it on, then renders the whole team', () => {
    const s = suggestStaff(loadContext(repo).company, { backend: ['laravel'], database: ['mysql', 'firebase'], qa: ['pest'] });
    assert.equal(s.find((x) => x.role === 'mobile-builder')?.suggested, false);
    assert.equal(s.find((x) => x.role === 'backend-builder')?.suggested, true);
    const off = loadContext(repo).company.departments.find((d) => d.id === 'marketing');
    assert.equal(off?.agents.length, 7, 'a lead and six specialists');
    assert.ok(off?.agents.every((a) => !a.enabled));
    const agent = deir(sb, ['staff', 'enable', 'marketing'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.notEqual(agent.status, 0);
    const r = deir(sb, ['staff', 'enable', 'marketing'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(loadProject(repo).departments, { marketing: true });
    const files = fs.readdirSync(path.join(repo, '.claude', 'agents'));
    for (const f of ['hapi.md', 'amun.md', 'nephthys.md', 'wepwawet.md', 'bennu.md', 'sobek.md', 'ra.md']) assert.ok(files.includes(f), f);
    const flow = fs.readFileSync(path.join(repo, '.claude/skills/deir-feature-flow/SKILL.md'), 'utf8');
    assert.match(flow, /SPECIALISTS:/);
    deir(sb, ['staff', 'disable', 'marketing'], { cwd: repo });
    assert.ok(!fs.readdirSync(path.join(repo, '.claude', 'agents')).includes('amun.md'));
  });

  it('Quality & Operations follows the choice made for Engineering, until it has its own', () => {
    const company = loadContext(repo).company;
    const on = (departments: Record<string, boolean>) =>
      staffedCompany(company, undefined, departments).departments.find((d) => d.id === 'quality')!.agents.filter((x) => x.enabled).map((x) => x.role);
    assert.deepEqual(on({ engineering: false }), []);
    assert.deepEqual(on({ engineering: false, quality: true }), ['qa-tester', 'security-reviewer', 'devops']);
  });

  it('marketing agents one by one: remove from the team, add while it is off, and Horus briefs a team with no lead', () => {
    const roles = () => loadContext(repo).company.departments.find((d) => d.id === 'marketing')!.agents.filter((a) => a.enabled).map((a) => a.role);
    const staff = (...args: string[]) => assert.equal(deir(sb, ['staff', ...args], { cwd: repo }).status, 0, args.join(' '));
    const list = loadProject(repo).agents;
    staff('enable', 'marketing');
    for (const r of ['marketer', 'brand-strategist', 'social-media', 'performance-ads', 'launch-pr']) staff('remove', r);
    assert.deepEqual(roles(), ['content-writer', 'seo-specialist']);
    assert.deepEqual(loadProject(repo).agents, list, 'the rest of the staff is untouched');
    const files = fs.readdirSync(path.join(repo, '.claude', 'agents'));
    assert.ok(files.includes('nephthys.md') && files.includes('wepwawet.md') && !files.includes('hapi.md'));
    const flow = fs.readFileSync(path.join(repo, '.claude/skills/deir-feature-flow/SKILL.md'), 'utf8');
    assert.match(flow, /no lead on this project, so you brief it/);
    assert.doesNotMatch(flow, /Marketing is off/);

    staff('remove', 'content-writer');
    staff('remove', 'seo-specialist');
    assert.deepEqual(loadProject(repo).departments, { marketing: false });
    staff('add', 'seo-specialist');
    assert.deepEqual(roles(), ['seo-specialist']);
    staff('disable', 'marketing');
    staff('enable', 'marketing');
    assert.equal(roles().length, 7, 'the switch is for the whole team');
    staff('disable', 'marketing');
  });

  it("a project's own unified flow (.deir/flow.md) is read first, and only when it exists", () => {
    const skill = () => fs.readFileSync(path.join(repo, '.claude/skills/deir-feature-flow/SKILL.md'), 'utf8');
    assert.doesNotMatch(skill(), /\.deir\/flow\.md/);
    fs.writeFileSync(path.join(repo, '.deir', 'flow.md'), '# Unified flow\n');
    assert.equal(deir(sb, ['sync'], { cwd: repo }).status, 0);
    assert.match(skill(), /unified flow comes first: \.deir\/flow\.md/);
    fs.rmSync(path.join(repo, '.deir', 'flow.md'));
    deir(sb, ['sync'], { cwd: repo });
    assert.doesNotMatch(skill(), /\.deir\/flow\.md/);
  });

  it('understands the request in chat, in Egyptian Arabic or English, and not a question', () => {
    assert.deepEqual(parseStaffIntent('شغّل الماركتنج على المشروع ده'), { department: 'marketing', on: true });
    assert.deepEqual(parseStaffIntent('enable marketing'), { department: 'marketing', on: true });
    assert.deepEqual(parseStaffIntent('اقفل الماركتنج'), { department: 'marketing', on: false });
    assert.deepEqual(parseStaffIntent('disable quality and operations'), { department: 'quality', on: false });
    assert.equal(parseStaffIntent('نشغل الماركتنج؟'), null);
    assert.equal(parseStaffIntent('marketing looks good'), null);
    const r = hook(sb, 'user-prompt-submit', { prompt: 'شغّل الماركتنج على المشروع ده' }, repo);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /department is now ON/);
    assert.equal(loadProject(repo).departments?.marketing, true);
  });

  it("lets the team's own git workflow through the guard", () => {
    for (const c of ['git push -u origin feat/wallet-topup', 'gh pr create --base develop --fill', 'git switch -c feat/x develop', 'git worktree add ../x -b feat/y', 'composer test']) {
      assert.equal(checkCommand(c), null, c);
    }
    assert.ok(checkCommand('git push origin main'));
    assert.ok(checkCommand('deir staff add mobile-builder'));
  });
});

describe('repo links and the clone', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('turns any remote into its web page, and reads branch, last commit and changes', () => {
    const cases: [string, string | null][] = [
      ['git@github.com:example-org/example-api.git', 'https://github.com/example-org/example-api'],
      ['ssh://git@gitlab.com/group/sub/proj.git', 'https://gitlab.com/group/sub/proj'],
      ['git@bitbucket.org:team/repo.git', 'https://bitbucket.org/team/repo'],
      ['https://user@bitbucket.org/team/repo.git', 'https://bitbucket.org/team/repo'],
      ['C:/repos/x', null],
      ['/home/me/repo', null],
    ];
    for (const [remote, web] of cases) assert.equal(remoteWebUrl(remote), web, remote);
    const repo = gitRepo(sb, 'info');
    git(sb, repo, ['remote', 'add', 'origin', 'git@github.com:example-org/info.git']);
    fs.writeFileSync(path.join(repo, 'new.txt'), 'x');
    const i = repoInfo(repo);
    assert.equal(i.web_url, 'https://github.com/example-org/info');
    assert.equal(i.current_branch, 'main');
    assert.equal(i.last_commit?.subject, 'initial');
    assert.equal(i.changed_files, 1);
  });

  it("keeps Deir's files out of git with .git/info/exclude, shared by worktrees, and takes them out again", () => {
    const repo = gitRepo(sb, 'exclude');
    const file = path.join(repo, '.git', 'info', 'exclude');
    fs.writeFileSync(file, '# mine\n*.log\n');
    const listed = updateGitExclude(repo, ['.claude/agents/horus.md', 'composer.json', 'AGENTS.md']);
    assert.deepEqual(listed, ['.deir/', '.claude/agents/horus.md', 'AGENTS.md'], 'tracked files are not listed');
    updateGitExclude(repo, ['.claude/agents/horus.md']);
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.match(/>>> deir/g)?.length, 1, 'one block, rewritten');
    assert.match(text, /^# mine\n\*\.log\n/);
    git(sb, repo, ['worktree', 'add', '-q', path.join(sb.dir, 'exclude-wt'), '-b', 'feat/x']);
    fs.mkdirSync(path.join(sb.dir, 'exclude-wt', '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(sb.dir, 'exclude-wt', '.claude', 'agents', 'horus.md'), 'x');
    assert.equal(git(sb, path.join(sb.dir, 'exclude-wt'), ['status', '--porcelain']).stdout, '', 'the worktree uses the same exclude file');
    clearGitExclude(repo);
    assert.equal(fs.readFileSync(file, 'utf8'), '# mine\n*.log\n');
  });

  it('deir sync --git-exclude remembers it', () => {
    const repo = initProject(sb, 'team-repo', [], { staffed: true });
    const r = deir(sb, ['sync', '--no-githooks', '--git-exclude'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kept out of git in this clone/);
    assert.equal(loadProject(repo).git_exclude, true);
    assert.equal(git(sb, repo, ['status', '--porcelain', '--untracked-files=all']).stdout, '', "nothing of Deir's shows in git status");
  });
});

describe('the local domain', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('makes its own CA and a certificate for the domain only, and adds and removes its hosts line', () => {
    assert.ok(isLocalDomain('deir.test'));
    assert.ok(!isLocalDomain('deir.com'));
    const c = ensureLocalCert(sb.deirHome, 'deir.test');
    const ca = new crypto.X509Certificate(fs.readFileSync(c.caCert));
    const leaf = new crypto.X509Certificate(fs.readFileSync(c.cert));
    assert.ok(leaf.checkIssued(ca));
    assert.ok(leaf.verify(ca.publicKey));
    assert.equal(leaf.checkHost('deir.test'), 'deir.test');
    assert.equal(leaf.checkHost('example.com'), undefined);
    assert.equal(ensureLocalCert(sb.deirHome, 'deir.test').created, false, 'kept while valid');
    assert.equal(ensureLocalCert(sb.deirHome, 'office.test').created, true, 'renewed for another name');
    // Its hosts line is added and removed in a hosts file.
    const file = path.join(sb.dir, 'hosts');
    fs.writeFileSync(file, '127.0.0.1 localhost\n');
    assert.equal(hostsStatus('deir.test', file).present, false);
    assert.equal(setHostsEntry('deir.test', true, file).present, true);
    assert.equal(setHostsEntry('deir.test', false, file).present, false);
    assert.match(fs.readFileSync(file, 'utf8'), /^127\.0\.0\.1 localhost/);
  });
});

describe('the office remembers the browser', () => {
  let sb: Sandbox;
  const token = 'a'.repeat(48);
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('sets a cookie when the token is shown once, then needs no token; refuses other origins and hosts', async () => {
    const app = officeApp({ home: sb.deirHome, token, webDir: null });
    const first = await app.request(`http://deir.localhost:4417/api/projects?token=${token}`);
    assert.equal(first.status, 200);
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    assert.match(cookie, /^deir_local=/);
    assert.match(first.headers.get('set-cookie') ?? '', /HttpOnly/i);
    assert.match(first.headers.get('set-cookie') ?? '', /SameSite=Strict/i);
    const again = await app.request('http://deir.localhost:4417/api/projects', { headers: { cookie } });
    assert.equal(again.status, 200);
    const none = await app.request('http://deir.localhost:4417/api/projects');
    assert.equal(none.status, 403);
    const csrf = await app.request('http://deir.localhost:4417/api/skills/discover', { method: 'POST', headers: { cookie, origin: 'http://localhost:5173', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(csrf.status, 403, 'a write with the cookie from another origin');
    const evil = await app.request(`http://evil.example:4417/api/projects?token=${token}`);
    assert.equal(evil.status, 403, 'DNS rebinding: unknown host');
    const domain = officeApp({ home: sb.deirHome, token, webDir: null, localHosts: ['deir.test'] });
    assert.equal((await domain.request(`https://deir.test:4418/api/projects?token=${token}`)).status, 200);
  });

  it('serves a rebuilt index.html without a restart', async () => {
    const web = path.join(sb.dir, 'web');
    fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(web, 'index.html'), '<html>v1</html>');
    const app = officeApp({ home: sb.deirHome, token, webDir: web });
    assert.match(await (await app.request('http://127.0.0.1:4417/')).text(), /v1/);
    fs.writeFileSync(path.join(web, 'index.html'), '<html>v2</html>');
    assert.match(await (await app.request('http://127.0.0.1:4417/')).text(), /v2/);
  });
});
