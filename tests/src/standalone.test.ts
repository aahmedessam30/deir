// Standalone projects: a project with no organization (workspace level). Init without --company, its own
// budget only, the workspace roster, project-level members, moving it into an organization and back,
// top-level projects in a workspace file, and the office's /api/projects and /api/workspace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import {
  eventStore,
  canProject, checkBudget, createSession, createUser, decideToolCall, findProjectEntry, importWorkspace, listProjectMembers, listProjects,
  loadContext, loadProject, parseWorkspace, principalFor, roleInProject, sessionContext, setMember, setProjectMember, type Principal,
} from '@deir/core';
import { deir, gitRepo, initProject, sandbox, type Sandbox } from './helpers.js';

describe('standalone projects (no organization)', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = gitRepo(sb, 'side-tool');
  });
  after(() => sb.cleanup());

  it('deir init without --company makes a standalone project with the workspace roster', () => {
    const r = deir(sb, ['init', '--project', 'side-tool', '--name', 'Side tool', '--no-githooks'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /side-tool \(standalone: no organization\)/);
    assert.equal(loadProject(repo).company, null);
    assert.match(fs.readFileSync(path.join(repo, '.deir', 'project.yaml'), 'utf8'), /^company: null$/m);
    // Registered in DEIR_HOME/workspace, not under any organization.
    assert.ok(findProjectEntry(null, 'side-tool', sb.deirHome));
    assert.ok(fs.existsSync(path.join(sb.deirHome, 'workspace', 'roster.yaml')));
    assert.ok(!fs.existsSync(path.join(sb.deirHome, 'companies')), 'no organization was created');
    // Agents are rendered from the default template; the company name is the project's.
    assert.ok(fs.existsSync(path.join(repo, '.claude', 'agents', 'horus.md')));
    const ctx = loadContext(repo, sb.deirHome);
    assert.equal(ctx.company.standalone, true);
    assert.match(sessionContext(ctx), /standalone \(no organization/);
    // Re-running init keeps it standalone.
    assert.equal(deir(sb, ['init', '--no-githooks'], { cwd: repo }).status, 0);
    assert.equal(loadProject(repo).company, null);
  });

  it('has only its own budget: unlimited by default, settable by --project without --org', () => {
    const ctx = loadContext(repo, sb.deirHome);
    const before = checkBudget(sb.deirHome, ctx.company, ctx.project);
    assert.equal(before.organization.policy.mode, 'unlimited');
    assert.equal(before.project.policy.mode, 'unlimited');
    const org = deir(sb, ['budget', 'set', 'limited', '--monthly', '50'], { cwd: repo });
    assert.equal(org.status, 64, 'no organization budget to set');
    assert.match(org.stderr, /standalone project has no organization budget/);
    const r = deir(sb, ['budget', 'set', 'limited', '--monthly', '20', '--project', 'side-tool'], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /side-tool \(standalone\): budget limited/);
    const after = checkBudget(sb.deirHome, ctx.company, loadProject(repo));
    assert.equal(after.project.policy.monthly_usd, 20);
    assert.equal(after.organization.policy.mode, 'unlimited');
    // A budget written into the workspace's company.yaml is never read.
    const wsFile = path.join(sb.deirHome, 'workspace', 'company.yaml');
    fs.writeFileSync(wsFile, "id: ''\nname: Workspace\ntemplate: software-company\nbudget: { mode: limited, monthly_usd: 1 }\n");
    assert.equal(loadContext(repo, sb.deirHome).company.budget.mode, 'unlimited');
  });

  it('project move is for humans: the command refuses agent sessions and the guard blocks it', () => {
    const r = deir(sb, ['project', 'move', 'side-tool', '--org', 'northwind'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(r.status, 3);
    assert.ok(decideToolCall({ tool_name: 'Bash', tool_input: { command: 'deir project move side-tool --org northwind' } }));
    assert.ok(decideToolCall({ tool_name: 'Bash', tool_input: { command: 'node packages/cli/dist/main.js project move --none' } }));
    assert.equal(decideToolCall({ tool_name: 'Bash', tool_input: { command: 'deir project list' } }), null);
    assert.ok(decideToolCall({ tool_name: 'Write', tool_input: { file_path: path.join(sb.deirHome, 'workspace', 'projects.yaml'), content: 'x' } }));
  });

  it('moves into an organization with its budget and project members, and back out; init refuses to switch organizations', () => {
    const user = createUser({ name: 'Sara', email: 'sara@example.com', password: 'sara-password-1' }, sb.deirHome);
    setProjectMember(null, 'side-tool', user.id, 'admin', sb.deirHome);
    initProject(sb, 'willow');   // creates the northwind organization
    assert.equal(deir(sb, ['project', 'move', 'side-tool', '--org', 'nope'], { cwd: sb.dir }).status, 64);
    const r = deir(sb, ['project', 'move', 'side-tool', '--org', 'northwind'], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /moved side-tool: \(standalone\) -> northwind/);
    assert.match(r.stdout, /1 project member\(s\) moved/);
    assert.equal(loadProject(repo).company, 'northwind');
    assert.equal(findProjectEntry(null, 'side-tool', sb.deirHome), undefined);
    assert.equal(findProjectEntry('northwind', 'side-tool', sb.deirHome)?.budget?.monthly_usd, 20, 'its own budget moved with it');
    assert.equal(listProjectMembers('northwind', 'side-tool', sb.deirHome)[0]?.role, 'admin');
    assert.ok(eventStore(repo).list({ type: 'project.move' }).length, 'the move is an event');
    // Moving again to where it is, or a missing project, is refused.
    assert.notEqual(deir(sb, ['project', 'move', 'side-tool', '--org', 'northwind'], { cwd: sb.dir }).status, 0);
    assert.notEqual(deir(sb, ['project', 'move', 'ghost', '--none'], { cwd: sb.dir }).status, 0);
    // From inside the repo, with no project argument.
    const back = deir(sb, ['project', 'move', '--none'], { cwd: repo });
    assert.equal(back.status, 0, back.stderr);
    assert.equal(loadProject(repo).company, null);
    assert.ok(findProjectEntry(null, 'side-tool', sb.deirHome));
    const list = deir(sb, ['project', 'list', '--json'], { cwd: sb.dir });
    const rows = JSON.parse(list.stdout) as { id: string; org: string | null }[];
    assert.deepEqual(rows.map((x) => [x.org, x.id]).sort(), [[null, 'side-tool'], ['northwind', 'willow-studio']].sort());
    // init never switches organizations; it points at project move.
    const init = deir(sb, ['init', '--company', 'northwind', '--no-githooks'], { cwd: repo });
    assert.equal(init.status, 64);
    assert.match(init.stderr, /deir project move side-tool --org northwind/);
  });
});

describe('project permissions', () => {
  const user = (roles: Record<string, 'owner' | 'admin' | 'member' | 'viewer'>, projectRoles: Record<string, 'owner' | 'admin' | 'member' | 'viewer'> = {}): Principal => ({
    id: 'u-1', name: 'Mona', workspaceOwner: false, roles, projectRoles,
  });

  it('a standalone project: the workspace owner and explicit project members only; in an organization: the stronger of the organization role and the project role', () => {
    const owner: Principal = { id: 'o', name: 'Owner', workspaceOwner: true, roles: {} };
    assert.ok(canProject(owner, 'manage_org', null, 'side'));
    assert.ok(!canProject(user({ northwind: 'owner' }), 'read', null, 'side'), 'an organization role does not reach a standalone project');
    const viewer = user({}, { '-/side': 'viewer' });
    assert.ok(canProject(viewer, 'read', null, 'side'));
    assert.ok(!canProject(viewer, 'decide_approval', null, 'side'));
    assert.ok(canProject(user({}, { '-/side': 'admin' }), 'decide_approval', null, 'side'));
    assert.ok(!canProject(user({}, { '-/side': 'admin' }), 'read', null, 'other'));

    assert.ok(canProject(user({ northwind: 'member' }), 'read', 'northwind', 'web'));
    assert.ok(!canProject(user({ northwind: 'viewer' }), 'decide_approval', 'northwind', 'web'));
    const both = user({ northwind: 'viewer' }, { 'northwind/web': 'admin' });
    assert.equal(roleInProject(both, 'northwind', 'web'), 'admin');
    assert.equal(roleInProject(both, 'northwind', 'api'), 'viewer');
    assert.ok(canProject(user({}, { 'northwind/web': 'member' }), 'read', 'northwind', 'web'), 'a project member who is not in the organization');
    assert.ok(!canProject(null, 'read', 'northwind', 'web'));
  });
});

describe('workspace import: top-level projects', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('registers top-level projects as standalone, idempotently, refuses an org on one, and the CLI report lists them', () => {
    const doc = {
      organizations: [{ id: 'sinai-soft', name: 'Sinai Soft', projects: [{ id: 'api', repo: { url: 'https://git.example.com/sinai-soft/api' } }] }],
      projects: [
        { id: 'portfolio', name: 'Portfolio', status: 'new', repo: { url: 'https://git.example.com/me/portfolio' }, stack: { frontend: ['Next.js'] }, budget: { mode: 'limited', monthly_usd: 10 } },
        { id: 'notes', repo: { path: '../notes' } },
      ],
    };
    const ws = parseWorkspace(doc, sb.dir);
    assert.deepEqual(ws.projects.map((p) => p.id), ['portfolio', 'notes']);
    assert.deepEqual(ws.projects[0]?.stack?.frontend, ['nextjs'], 'labels are read as stack ids');
    const r = importWorkspace(ws, sb.deirHome);
    assert.deepEqual(r.projects.map((p) => [p.org, p.id, p.change]), [['sinai-soft', 'api', 'created'], [null, 'portfolio', 'created'], [null, 'notes', 'created']]);
    assert.deepEqual(listProjects(null, sb.deirHome).map((p) => p.id).sort(), ['notes', 'portfolio']);
    assert.equal(findProjectEntry(null, 'portfolio', sb.deirHome)?.budget?.monthly_usd, 10);
    assert.deepEqual(importWorkspace(parseWorkspace(doc, sb.dir), sb.deirHome).projects.map((p) => p.change), ['unchanged', 'unchanged', 'unchanged']);
    // A file with only top-level projects is fine; an org on one, a duplicate, or no list at all is not.
    assert.equal(parseWorkspace({ projects: [{ id: 'solo' }] }).organizations.length, 0);
    assert.throws(() => parseWorkspace({}), /no "organizations" list and no top-level "projects" list/);
    assert.throws(() => parseWorkspace({ projects: [{ id: 'x', org: 'sinai-soft' }] }), /has no organization/);
    assert.throws(() => parseWorkspace({ projects: [{ id: 'x' }, { id: 'x' }] }), /listed twice/);
    // The CLI lists standalone projects in its report.
    const file = path.join(sb.dir, 'ws.yaml');
    fs.writeFileSync(file, 'projects:\n  - id: solo\n    repo: { url: https://git.example.com/me/solo }\n');
    const cli = deir(sb, ['workspace', 'import', file], { cwd: sb.dir });
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /standalone projects \(no organization\):\n  solo \(active\): created, not cloned yet/);
  });
});

describe('office: /api/projects and /api/workspace', () => {
  let sb: Sandbox;
  let solo: string;
  const token = 'local-token-0123456789';
  const headers = { 'x-deir-token': token, 'content-type': 'application/json' };
  const base = 'http://office.test';
  before(() => {
    sb = sandbox();
    initProject(sb, 'willow');
    solo = gitRepo(sb, 'solo');
    deir(sb, ['init', '--project', 'solo', '--no-githooks'], { cwd: solo });
    deir(sb, ['feature', 'new', 'Landing page'], { cwd: solo });
    deir(sb, ['approval', 'request', '--kind', 'G1', '--feature', 'landing-page', '--title', 'Spec'], { cwd: solo });
  });
  after(() => sb.cleanup());

  const local = () => officeApp({ home: sb.deirHome, token });

  it('GET /api/projects lists every project with its organization or null; a standalone one has its own routes, approvals and budget with org null', async () => {
    const app = local();
    const body = (await (await app.request('http://127.0.0.1/api/projects', { headers })).json()) as { projects: { id: string; org: string | null; role: string }[] };
    assert.deepEqual(body.projects.map((p) => [p.org, p.id]), [['northwind', 'willow-studio'], [null, 'solo']]);
    assert.ok(body.projects.every((p) => p.role === 'owner'));
    const only = (await (await app.request('http://127.0.0.1/api/projects?org=none', { headers })).json()) as { projects: { id: string }[] };
    assert.deepEqual(only.projects.map((p) => p.id), ['solo']);

    const detail = await app.request('http://127.0.0.1/api/projects/solo', { headers });
    assert.equal(detail.status, 200);
    const d = (await detail.json()) as { org: string | null; project: { company: string | null } };
    assert.equal(d.org, null);
    assert.equal(d.project.company, null);
    assert.equal((await app.request('http://127.0.0.1/api/projects/willow-studio?org=northwind', { headers })).status, 200);
    assert.equal((await app.request('http://127.0.0.1/api/projects/nope', { headers })).status, 404);
    const approvals = (await (await app.request('http://127.0.0.1/api/approvals', { headers })).json()) as { company: string | null; project: string }[];
    assert.ok(approvals.some((a) => a.company === null && a.project === 'solo'));
    const put = await app.request('http://127.0.0.1/api/projects/solo/budget', { method: 'PUT', headers, body: JSON.stringify({ mode: 'limited', monthly_usd: 15 }) });
    assert.equal(put.status, 200);
    assert.equal(findProjectEntry(null, 'solo', sb.deirHome)?.budget?.monthly_usd, 15);
    const budget = (await (await app.request('http://127.0.0.1/api/budget', { headers })).json()) as { projects: { company: string | null; project: string }[] };
    assert.ok(budget.projects.some((p) => p.company === null && p.project === 'solo'));
  });

  it('POST /api/projects registers a project with or without an organization', async () => {
    const app = local();
    const post = (body: unknown) => app.request('http://127.0.0.1/api/projects', { method: 'POST', headers, body: JSON.stringify(body) });
    const a = await post({ id: 'northwind-web', name: 'Northwind web', status: 'new', repo: { url: 'https://git.example.com/northwind/web' }, stack: { frontend: ['react'] } });
    assert.equal(a.status, 201);
    assert.equal(((await a.json()) as { project: { org: string | null } }).project.org, null);
    assert.ok(findProjectEntry(null, 'northwind-web', sb.deirHome));
    const b = await post({ id: 'api', org: 'northwind', repo: { url: 'https://git.example.com/northwind/api' } });
    assert.equal(b.status, 201);
    assert.ok(findProjectEntry('northwind', 'api', sb.deirHome));
    assert.equal((await post({ id: 'api', org: 'northwind' })).status, 409);
    assert.equal((await post({ id: 'x', org: 'ghost' })).status, 404);
    assert.equal((await post({ id: 'Bad Id' })).status, 400);
    assert.equal((await post({ id: 'y', stack: { backend: ['react'] } })).status, 400);
    assert.equal((await post({ id: 'z', repo: { path: 'relative/dir' } })).status, 400);
  });

  it('GET /api/workspace summarizes organizations, projects, approvals and spend', async () => {
    const body = (await (await local().request('http://127.0.0.1/api/workspace', { headers })).json()) as {
      organizations: { id: string; projects: number }[];
      projects: { total: number; standalone: number; by_status: Record<string, number>; not_cloned: number };
      approvals: { pending: number };
      stacks: { catalog: number };
    };
    assert.deepEqual(body.organizations.map((o) => [o.id, o.projects]), [['northwind', 2]]);
    assert.equal(body.projects.total, 4);
    assert.equal(body.projects.standalone, 2);
    assert.equal(body.projects.by_status.new, 1);
    assert.equal(body.projects.not_cloned, 2);
    assert.ok(body.approvals.pending >= 1);
    assert.ok(body.stacks.catalog > 100);
  });

  it('server mode: a standalone project is reached by the workspace owner and its project members only', async () => {
    const owner = createUser({ name: 'Owner', email: 'owner@example.com', password: 'owner-password-1', workspaceOwner: true }, sb.deirHome);
    const mona = createUser({ name: 'Mona', email: 'mona@example.com', password: 'mona-password-1' }, sb.deirHome);
    const omar = createUser({ name: 'Omar', email: 'omar@example.com', password: 'omar-password-1' }, sb.deirHome);
    setMember('northwind', omar.id, 'owner', sb.deirHome);
    const app = officeApp({ home: sb.deirHome, mode: 'server' });
    const as = (id: string) => ({ cookie: `deir_session=${createSession(id, sb.deirHome).token}`, origin: base, 'content-type': 'application/json' });
    const ids = async (id: string) => ((await (await app.request(`${base}/api/projects`, { headers: as(id) })).json()) as { projects: { id: string }[] }).projects.map((p) => p.id);

    assert.ok((await ids(owner.id)).includes('solo'));
    assert.ok(!(await ids(omar.id)).includes('solo'), 'an organization owner does not see a standalone project');
    assert.ok((await ids(omar.id)).includes('willow-studio'));
    assert.deepEqual(await ids(mona.id), []);
    assert.equal((await app.request(`${base}/api/projects/solo`, { headers: as(mona.id) })).status, 403);
    // Only the workspace owner adds standalone projects; an organization owner adds to their organization.
    assert.equal((await app.request(`${base}/api/projects`, { method: 'POST', headers: as(omar.id), body: JSON.stringify({ id: 'side' }) })).status, 403);
    assert.equal((await app.request(`${base}/api/projects`, { method: 'POST', headers: as(omar.id), body: JSON.stringify({ id: 'side', org: 'northwind' }) })).status, 201);

    // The workspace owner gives Mona a role on the standalone project.
    const add = await app.request(`${base}/api/projects/solo/members`, { method: 'POST', headers: as(owner.id), body: JSON.stringify({ email: 'mona@example.com', role: 'viewer' }) });
    assert.equal(add.status, 200);
    assert.equal(principalFor(mona.id, sb.deirHome)?.projectRoles?.['-/solo'], 'viewer');
    assert.deepEqual(await ids(mona.id), ['solo']);
    assert.equal((await app.request(`${base}/api/projects/solo`, { headers: as(mona.id) })).status, 200);
    assert.equal((await app.request(`${base}/api/projects/solo/budget`, { method: 'PUT', headers: as(mona.id), body: JSON.stringify({ mode: 'unlimited' }) })).status, 403);
    const approvals = (await (await app.request(`${base}/api/approvals`, { headers: as(mona.id) })).json()) as { project: string; canDecide: boolean }[];
    assert.ok(approvals.length && approvals.every((a) => a.project === 'solo' && !a.canDecide));
    assert.equal((await app.request(`${base}/api/projects/solo/members/${mona.id}`, { method: 'DELETE', headers: as(mona.id) })).status, 403);
    assert.equal((await app.request(`${base}/api/projects/solo/members/${mona.id}`, { method: 'DELETE', headers: as(owner.id) })).status, 200);
    assert.deepEqual(await ids(mona.id), []);
  });
});
