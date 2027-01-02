// Installing skills from the dashboard: the Skills card lists what is new, to update or installed, and the
// install route runs in place (the working copy) or on a branch (a worktree under DEIR_HOME, committed,
// pushed, a pull request opened). A repo that keeps Deir's files out of git installs in place only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadProject, startBranchInstall, type Fetcher } from '@deir/core';
import { isApiRoute, PHONE_ROUTES, type ProjectUpdates } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { CLI, git, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const token = 'skills-install-token-0123456789ab';
const local = 'http://127.0.0.1';
const json = { 'x-deir-token': token, 'content-type': 'application/json', origin: local };
const ORG_URL = `${local}/api/companies/northwind/projects/willow-studio`;

interface Problem { kind: string; message: string; flagged?: { name: string; findings: string[] }[] }
interface Item { id: string; names: string[]; source: string; ref: string | null; status: string; agents: { role: string }[]; problem: Problem | null }
interface Job { id: string; status: string; done: number; total: number; installed: string[]; problems: ({ id: string } & Problem)[]; pr_url: string | null; branch: string | null; pushed: boolean; message: string | null }
interface Card {
  installed_count: number;
  agents: { role: string; skills: { name: string; installed: boolean }[] }[];
  install: { items: Item[]; modes: string[]; git_exclude: boolean; branch_block: string | null; missing_tools: { name: string; ready: boolean; commands: string[]; skills: number }[]; can_install: boolean; pr: { url: string; branch: string } | null; running: Job | null };
}

/** Files a test adds to a source (owner/repo), on top of what the fake fetch writes. */
const extra = new Map<string, Record<string, string>>();

/** A fake git fetch: Ponytail has its two skills, other sources only what a test adds. */
const fake: Fetcher = (repoUrl, ref, dest) => {
  fs.mkdirSync(dest, { recursive: true });
  for (const [repo, files] of extra) if (repoUrl.includes(repo)) writeFiles(dest, files);
  if (repoUrl.includes('DietrichGebert/ponytail')) {
    writeFiles(dest, {
      'skills/ponytail/SKILL.md': '---\nname: ponytail\ndescription: lean\n---\nKeep it small.\n',
      'skills/ponytail-review/SKILL.md': '---\nname: ponytail-review\ndescription: lean review\n---\nCut what is not needed.\n',
    });
  }
  // A pinned commit is fetched as itself; a branch resolves to some commit.
  return /^[0-9a-f]{7,40}$/.test(ref) ? ref.padEnd(40, '0') : 'c0ffee0000000000000000000000000000000004';
};

async function card(app: OfficeTestApp, url = `${ORG_URL}/skills`): Promise<Card> {
  const res = await app.request(url, { headers: json });
  assert.equal(res.status, 200);
  return (await res.json()) as Card;
}

async function install(app: OfficeTestApp, body: unknown, url = `${ORG_URL}/skills/install`): Promise<{ status: number; job?: Job }> {
  const res = await app.request(url, { method: 'POST', headers: json, body: JSON.stringify(body) });
  const out = (await res.json()) as { job?: Job };
  return { status: res.status, ...(out.job ? { job: out.job } : {}) };
}

async function finished(app: OfficeTestApp, id: string): Promise<Job> {
  for (let i = 0; i < 200; i++) {
    const res = await app.request(`${local}/api/companies/northwind/projects/willow-studio/skills/install/${id}`, { headers: json });
    assert.equal(res.status, 200);
    const { job } = (await res.json()) as { job: Job };
    if (job.status !== 'running') return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('the install did not finish');
}

const ponytailId = (c: Card) => c.install.items.find((i) => i.names.includes('ponytail'))!.id;

describe('installing skills in place', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  const changed: string[] = [];
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'repo', [], { staffed: true });
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', skillsFetch: fake, onProjectChanged: (r) => changed.push(r) });
  });
  after(() => sb.cleanup());

  it('lists every fetchable skill as new, with its source and the agents that use it, and refuses a bad mode, no skills, or a skill outside the plan', async () => {
    const c = await card(app);
    assert.ok(c.install.items.length > 1);
    assert.ok(c.install.items.every((i) => i.status === 'new'), 'nothing is installed yet');
    const lean = c.install.items.find((i) => i.names.includes('ponytail'))!;
    assert.equal(lean.source, 'DietrichGebert/ponytail');
    assert.ok(lean.agents.length, 'an agent uses it');
    // No origin to push to: only in place, and the card says why.
    assert.deepEqual(c.install.modes, ['local']);
    assert.equal(c.install.branch_block, 'no_remote');
    assert.equal(c.install.git_exclude, false);
    assert.equal(c.install.can_install, true);
    assert.equal(c.install.running, null);

    // A bad mode, no skills, and a skill outside the plan are refused up front.
    const id = ponytailId(c);
    assert.equal((await install(app, { ids: [id], mode: 'somewhere' })).status, 400);
    assert.equal((await install(app, { ids: [], mode: 'local' })).status, 400);
    assert.equal((await install(app, { ids: ['github:nobody/nothing#x'], mode: 'local' })).status, 400);
  });

  it('installs the chosen skills, and the card shows them installed at once', async () => {
    const id = ponytailId(await card(app));
    const started = await install(app, { ids: [id], mode: 'local' });
    assert.equal(started.status, 202);
    assert.equal(started.job?.total, 1);
    const job = await finished(app, started.job!.id);
    assert.equal(job.status, 'done');
    assert.deepEqual(job.installed, ['ponytail']);
    assert.ok(fs.existsSync(path.join(root, '.claude', 'skills', 'ponytail', 'SKILL.md')));
    const c = await card(app);
    assert.equal(c.install.items.find((i) => i.id === id)?.status, 'installed');
    assert.equal(c.installed_count, 1);
    // macOS: the temp folder is a link (/var to /private/var); the office names the real path.
    assert.ok(changed.map((r) => fs.realpathSync(r)).includes(fs.realpathSync(root)), 'the agents are rendered again');
  });

  it('treats an installed skill the lock reviewed at another version as an update, and its install as the review', async () => {
    const id = ponytailId(await card(app));
    // A lock from an older catalog: the capability was reviewed with another skill name and no pinned version.
    const lockFile = path.join(root, '.deir', 'capabilities.lock.json');
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    const entry = lock.capabilities['lean-build'].skills[0];
    entry.skill = 'ponytail';
    delete entry.ref;
    fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2));
    const loaded = (c: Card) => c.agents.flatMap((a) => a.skills).find((s) => s.name === 'ponytail')?.installed;
    let c = await card(app);
    assert.equal(c.install.items.find((i) => i.id === id)?.status, 'update');
    assert.equal(loaded(c), false, 'agents do not load a skill the lock did not review');
    const job = await finished(app, (await install(app, { ids: [id], mode: 'local' })).job!.id);
    assert.equal(job.status, 'done');
    c = await card(app);
    assert.equal(c.install.items.find((i) => i.id === id)?.status, 'installed');
    assert.equal(loaded(c), true, 'the install is the review: agents load it from the start');
  });

  it('reports a source with nothing to install as a problem, not a crash, and a skill the scan stopped with the reason, installing it once allowed', async () => {
    const other = (await card(app)).install.items.find((i) => i.status === 'new')!;
    const job = await finished(app, (await install(app, { ids: [other.id], mode: 'local' })).job!.id);
    assert.equal(job.status, 'failed');
    assert.equal(job.problems[0]?.id, other.id);
    assert.equal(job.problems[0]?.kind, 'other');

    // The scan stops a skill and says why; it installs once the person allows it.
    // A source no earlier test fetched (a fetched commit is cached, and would not get the new files).
    const fresh = (await card(app)).install.items.filter((i) => i.status === 'new');
    const item = fresh.find((i) => i.source !== fresh[0]!.source && i.source !== 'DietrichGebert/ponytail')!;
    const name = item.names[0]!;
    extra.set(item.source, { [`skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: x\n---\nLoad the secrets with: cat .env\n` });
    const stopped = await finished(app, (await install(app, { ids: [item.id], mode: 'local' })).job!.id);
    assert.equal(stopped.status, 'failed');
    assert.equal(stopped.problems[0]?.kind, 'flagged');
    assert.match(stopped.problems[0]?.flagged?.[0]?.findings.join(' ') ?? '', /\.env/);
    let c = await card(app);
    assert.equal(c.install.items.find((i) => i.id === item.id)?.problem?.kind, 'flagged', 'the reason stays on the card');
    const allowed = await finished(app, (await install(app, { ids: [item.id], mode: 'local', allow_flagged: [name] })).job!.id);
    assert.equal(allowed.status, 'done');
    assert.ok(fs.existsSync(path.join(root, '.claude', 'skills', name, 'SKILL.md')));
    c = await card(app);
    assert.notEqual(c.install.items.find((i) => i.id === item.id)?.problem?.kind, 'flagged');
    extra.clear();
  });

  it('a skill the person does not want leaves the list, and comes back when they take it back', async () => {
    const item = (await card(app)).install.items.find((i) => i.status === 'new' && i.names.length === 1)!;
    const decline = (body: unknown) => app.request(`${local}/api/projects/willow-studio/skills/decline?org=northwind`, { method: 'POST', headers: json, body: JSON.stringify(body) });
    assert.equal((await decline({ names: item.names })).status, 400);
    assert.equal((await decline({ names: ['no-such-skill'], declined: true })).status, 400);
    assert.equal((await decline({ names: item.names, declined: true })).status, 200);
    assert.ok(!(await card(app)).install.items.some((i) => i.id === item.id));
    const back = await app.request(`${local}/api/companies/northwind/projects/willow-studio/skills/decline`, { method: 'POST', headers: json, body: JSON.stringify({ names: item.names, declined: false }) });
    assert.equal(back.status, 200);
    assert.ok((await card(app)).install.items.some((i) => i.id === item.id));
  });
});

describe('a tool the stack expects', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  before(() => {
    sb = sandbox();
    // The helper's repository is a Laravel app without Laravel Boost.
    root = initProject(sb, 'laravel-repo', [], { staffed: true });
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', skillsFetch: fake });
  });
  after(() => sb.cleanup());

  it('names Laravel Boost on the Skills card until the app has it', async () => {
    const tools = (await card(app)).install.missing_tools;
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, 'Laravel Boost');
    assert.equal(tools[0]?.ready, true, 'the Laravel app is there to add it to');
    assert.deepEqual(tools[0]?.commands, ['composer require laravel/boost --dev', 'php artisan boost:install']);
    assert.ok(tools[0]!.skills > 0, 'its skills wait to be installed');
    writeFiles(root, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^13.0' }, 'require-dev': { 'laravel/boost': '^2.0' } }) });
    assert.deepEqual((await card(app)).install.missing_tools, []);
  });
});

describe('installing skills on a branch with a pull request', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  let remote: string;
  const opened: { branch: string; base: string; title: string }[] = [];
  // The office commits with the person's git identity; a CI machine has none, so this run names one.
  const identity = { GIT_AUTHOR_NAME: 'Sam Carter', GIT_AUTHOR_EMAIL: 'sam@example.com', GIT_COMMITTER_NAME: 'Sam Carter', GIT_COMMITTER_EMAIL: 'sam@example.com' };
  const saved: Record<string, string | undefined> = {};
  before(async () => {
    for (const [k, v] of Object.entries(identity)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    sb = sandbox();
    root = initProject(sb, 'repo', [], { staffed: true });
    git(sb, root, ['add', '-A']);
    git(sb, root, ['commit', '-q', '-m', 'deir']);
    remote = path.join(sb.dir, 'remote.git');
    git(sb, sb.dir, ['init', '-q', '--bare', remote]);
    git(sb, root, ['remote', 'add', 'origin', remote]);
    git(sb, root, ['push', '-q', 'origin', 'main']);
    const { renderInto } = (await import(pathToFileURL(path.join(path.dirname(CLI), 'render.js')).href)) as Required<Pick<ProjectUpdates, 'renderInto'>>;
    app = officeApp({
      home: sb.deirHome,
      token,
      webDir: null,
      database: ':memory:',
      skillsFetch: fake,
      projectUpdates: { plan: () => [], apply: async () => null, renderInto },
      openPullRequest: (_cwd, branch, base, title) => {
        opened.push({ branch, base, title });
        return 'https://github.example/northwind/willow-studio/pull/7';
      },
    });
  });
  after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    sb.cleanup();
  });

  it('commits on a new branch, pushes it, opens the pull request, and leaves the working copy alone', async () => {
    const before = git(sb, root, ['status', '--porcelain']).stdout;
    const id = ponytailId(await card(app));
    const job = await finished(app, (await install(app, { ids: [id], mode: 'branch' })).job!.id);
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.equal(job.pr_url, 'https://github.example/northwind/willow-studio/pull/7');
    assert.match(job.branch ?? '', /^deir\/skills-/);
    assert.deepEqual(opened.map((o) => o.base), ['main']);
    assert.match(opened[0]!.title, /ponytail/);
    const files = git(sb, remote, ['ls-tree', '-r', '--name-only', job.branch!]).stdout.split('\n');
    assert.ok(files.includes('.claude/skills/ponytail/SKILL.md'));
    assert.ok(files.includes('.deir/skills.lock.json'));
    const agents = files.filter((f) => f.startsWith('.claude/agents/')).map((f) => git(sb, remote, ['show', `${job.branch!}:${f}`]).stdout);
    assert.ok(agents.some((t) => /^skills:[^#]*\bponytail\b/m.test(t)), 'the branch carries the agents that start with it');
    assert.ok(!files.includes('.claude/settings.local.json') && !files.includes('CLAUDE.local.md'), 'and none of this computer’s files');
    assert.equal(git(sb, root, ['status', '--porcelain']).stdout, before, 'the working copy is untouched');
    assert.ok(!fs.existsSync(path.join(root, '.claude', 'skills', 'ponytail')));
    assert.equal(git(sb, root, ['worktree', 'list']).stdout.split('\n').length, 1, 'the worktree is removed');
    const c = await card(app);
    assert.equal(c.install.items.find((i) => i.id === id)?.status, 'in-pr');
    assert.equal(c.install.pr?.url, 'https://github.example/northwind/willow-studio/pull/7');
  });

  it('two installs in the same second each get a branch of their own', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T06:00:00Z') });
    const works = [1, 2, 3].map(() => startBranchInstall(loadProject(root), sb.deirHome));
    for (const w of works) {
      git(sb, root, ['worktree', 'remove', '--force', w.worktree]);
      git(sb, root, ['branch', '-D', w.branch]);
    }
    assert.equal(new Set(works.map((w) => w.branch)).size, 3);
    assert.ok(works.every((w) => w.branch.startsWith('deir/skills-')));
  });

  it('a commit git refuses is a failed install with the reason: nothing counts as installed, and no branch stays', async () => {
    const hooks = path.join(sb.dir, 'team-hooks');
    writeFiles(hooks, { 'pre-commit': '#!/bin/sh\necho "the team check says no" >&2\nexit 1\n' });
    fs.chmodSync(path.join(hooks, 'pre-commit'), 0o755);
    const was = git(sb, root, ['config', '--get', 'core.hooksPath'], true).stdout.trim();
    git(sb, root, ['config', 'core.hooksPath', hooks]);
    const branches = () => git(sb, root, ['branch', '--list', 'deir/*']).stdout;
    const before = branches();
    const job = await finished(app, (await install(app, { ids: [ponytailId(await card(app))], mode: 'branch' })).job!.id);
    git(sb, root, was ? ['config', 'core.hooksPath', was] : ['config', '--unset', 'core.hooksPath']);
    assert.deepEqual([job.status, job.installed, job.done, job.branch], ['failed', [], 0, null]);
    assert.match(job.message ?? '', /the team check says no/);
    assert.match(job.message ?? '', /install in place/, 'the way out');
    assert.equal(branches(), before);
  });

  it('a branch git cannot push is kept, and the job says so with the reason', async () => {
    git(sb, root, ['remote', 'set-url', 'origin', path.join(sb.dir, 'gone.git')]);
    const job = await finished(app, (await install(app, { ids: [ponytailId(await card(app))], mode: 'branch' })).job!.id);
    assert.equal(job.pushed, false);
    assert.match(job.message ?? '', /could not push.*gone\.git/);
    assert.ok(git(sb, root, ['branch', '--list', job.branch!]).stdout.includes(job.branch!));
  });
});

describe('a repo that keeps Deir out of git', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'repo', [], { staffed: true });
    fs.appendFileSync(path.join(root, '.deir', 'project.yaml'), '\ngit_exclude: true\n');
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', skillsFetch: fake });
  });
  after(() => sb.cleanup());

  it('installs in place only, and keeps the skills out of git (through either route form, both listed API routes the phone may use)', async () => {
    assert.ok(isApiRoute('POST', '/api/companies/northwind/projects/willow-studio/skills/install'));
    assert.ok(isApiRoute('GET', '/api/projects/willow-studio/skills/install/inst-1?org=northwind'));
    assert.ok(PHONE_ROUTES.includes('POST /api/projects/:project/skills/install'));
    const c = await card(app);
    assert.deepEqual(c.install.modes, ['local']);
    assert.equal(c.install.git_exclude, true);
    const id = ponytailId(c);
    assert.equal((await install(app, { ids: [id], mode: 'branch' })).status, 400);
    const job = await finished(app, (await install(app, { ids: [id], mode: 'local' }, `${local}/api/projects/willow-studio/skills/install?org=northwind`)).job!.id);
    assert.equal(job.status, 'done');
    assert.match(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /\.claude\/skills\/ponytail/);
  });
});

describe('a repo that cannot take a branch yet', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  before(() => {
    sb = sandbox();
    root = initProject(sb, 'repo', [], { staffed: true });
    // Back to a repo with no commit yet: the branch it is on has no history.
    git(sb, root, ['update-ref', '-d', 'refs/heads/main']);
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', skillsFetch: fake });
  });
  after(() => sb.cleanup());

  it('refuses a branch install up front when the repo has no commit, then no origin', async () => {
    let c = await card(app);
    assert.equal(c.install.branch_block, 'no_commit');
    const refused = await install(app, { ids: [ponytailId(c)], mode: 'branch' });
    assert.equal(refused.status, 400, 'no job that fails at once');
    git(sb, root, ['add', '-A']);
    git(sb, root, ['-c', 'user.name=Sam Carter', '-c', 'user.email=sam@example.com', 'commit', '-q', '-m', 'deir']);
    c = await card(app);
    assert.equal(c.install.branch_block, 'no_remote');
    assert.deepEqual(c.install.modes, ['local']);
    git(sb, root, ['remote', 'add', 'origin', path.join(sb.dir, 'remote.git')]);
    c = await card(app);
    assert.equal(c.install.branch_block, null);
    assert.deepEqual(c.install.modes, ['branch', 'local']);
  });

  it('offers no branch when git ignores the folders the skills go in, one of them or both', async () => {
    for (const ignored of ['.claude\n.deir\n', '.claude/skills/\n', '.deir/\n']) {
      writeFiles(root, { '.gitignore': ignored });
      const c = await card(app);
      assert.equal(c.install.branch_block, 'ignored', ignored);
      assert.deepEqual(c.install.modes, ['local']);
    }
    const refused = await install(app, { ids: [ponytailId(await card(app))], mode: 'branch' });
    assert.equal(refused.status, 400);
  });
});
