// Milestone 3, Add project: path checks for every OS form, stack detection with evidence, staff
// suggestions (core), and the office routes the screen uses, ending in real projects created through
// POST /api/projects for both modes (existing code, new or empty repo) with 12 organizations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import {
  checkProjectPath, createCompany, createSession, createUser, detectStackWithEvidence, findProjectEntry, loadCompany, loadStacks, setMember, suggestStaff,
} from '@deir/core';
import { deir, gitRepo, LARAVEL_REACT, sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('add project: core helpers', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  it('checks paths in Windows, WSL, macOS and Linux form', () => {
    const win = checkProjectPath('C:\\Users\\Sam\\code\\northwind-web\\', { host: 'wsl' });
    assert.equal(win.style, 'windows');
    assert.equal(win.normalized, 'C:/Users/Sam/code/northwind-web');
    assert.equal(win.local, '/mnt/c/Users/Sam/code/northwind-web');
    assert.match(win.notes.join(' '), /Windows path/);

    const onMac = checkProjectPath('"C:/Users/Sam/code/site"', { host: 'posix' });
    assert.equal(onMac.given, 'C:/Users/Sam/code/site', 'quotes removed');
    assert.match(onMac.notes.join(' '), /cannot open it/);

    const unc = checkProjectPath('\\\\wsl$\\Ubuntu\\home\\sam\\code\\northwind-web', { host: 'wsl' });
    assert.equal(unc.style, 'wsl-unc');
    assert.equal(unc.local, '/home/sam/code/northwind-web');
    assert.equal(unc.register_as, '/home/sam/code/northwind-web', 'saved in a form this machine opens');
    const uncWin = checkProjectPath('\\\\wsl.localhost\\Ubuntu\\home\\sam\\x', { host: 'windows' });
    assert.equal(uncWin.style, 'unc');
    assert.equal(uncWin.register_as, '\\\\wsl.localhost\\Ubuntu\\home\\sam\\x');

    const wslDrive = checkProjectPath('/mnt/d/work/app', { host: 'windows' });
    assert.equal(wslDrive.style, 'wsl');
    assert.equal(wslDrive.local, 'D:\\work\\app');

    assert.equal(checkProjectPath('/Users/sam/code/site/../site2', { host: 'posix' }).normalized, '/Users/sam/code/site2');
    assert.match(checkProjectPath('code/site', { host: 'posix' }).problems.join(' '), /full path/);
    assert.match(checkProjectPath('   ', { host: 'posix' }).problems.join(' '), /Enter/);
  });

  it('looks into the folder: exists, git, empty, already set up', () => {
    const repo = gitRepo(sb, 'with-code');
    const c = checkProjectPath(repo);
    assert.equal(c.exists && c.is_directory && c.is_git_repo, true);
    assert.equal(c.is_empty, false);
    assert.equal(c.has_deir, false);
    const empty = path.join(sb.dir, 'empty');
    fs.mkdirSync(path.join(empty, '.git'), { recursive: true });
    const e = checkProjectPath(empty);
    assert.equal(e.is_empty, true, '.git alone is an empty repo');
    const file = path.join(sb.dir, 'a-file.txt');
    fs.writeFileSync(file, 'x');
    assert.match(checkProjectPath(file).problems.join(' '), /not a folder/);
    assert.equal(checkProjectPath(path.join(sb.dir, 'missing')).exists, false);
  });

  it('detects the stack with the files that show it', () => {
    const repo = gitRepo(sb, 'laravel-react');
    writeFiles(repo, { 'tests/Pest.php': '<?php\n', 'docker-compose.yml': 'services:\n  db:\n    image: mysql:8\n  cache:\n    image: redis:7\n' });
    const { stack, detected } = detectStackWithEvidence(repo);
    assert.ok(stack.backend.includes('laravel'));
    const laravel = detected.find((d) => d.id === 'laravel');
    assert.ok(laravel?.evidence.some((e) => e.startsWith('composer.json')), JSON.stringify(laravel));
    const react = detected.find((d) => d.id === 'react');
    assert.ok(react?.evidence.some((e) => e.includes('package.json')), JSON.stringify(react));
    assert.ok(detected.every((d) => d.label && d.layer));
    assert.equal(LARAVEL_REACT['composer.json'] !== undefined, true);
  });

  it('suggests staff from the stack', () => {
    deir(sb, ['init', '--company', 'northwind', '--project', 'laravel-react'], { cwd: path.join(sb.dir, 'laravel-react') });
    const co = loadCompany('northwind', sb.deirHome);
    const web = suggestStaff(co, { backend: ['laravel'], frontend: ['react'], qa: ['pest'] });
    const on = web.filter((s) => s.suggested).map((s) => s.role);
    for (const r of ['chief-of-staff', 'product-manager', 'backend-builder', 'frontend-builder', 'qa-tester', 'code-reviewer']) assert.ok(on.includes(r), r);
    assert.ok(!on.includes('mobile-builder'));
    assert.ok(!on.includes('marketer'), 'per-release agents are not suggested');
    assert.match(web.find((s) => s.role === 'backend-builder')?.reason ?? '', /Laravel/);
    const fresh = suggestStaff(co, {}, { isNew: true });
    assert.equal(fresh.find((s) => s.role === 'architect')?.suggested, true);
    assert.match(fresh.find((s) => s.role === 'architect')?.reason ?? '', /Proposes the stack/);
  });
});

describe('add project: office routes and creating projects', () => {
  let sb: Sandbox;
  let codeRepo: string;
  let emptyRepo: string;
  const token = 'test-token-0123456789';
  const headers = { 'x-deir-token': token, 'content-type': 'application/json' };
  const ORGS = ['northwind', 'sinai-soft', 'nile-labs', 'acme-studio', 'aswan-digital', 'delta-freight', 'granite-works', 'lotus-learning', 'oasis-retail', 'papyrus-press', 'red-sea-travel', 'sahara-health'];
  before(() => {
    sb = sandbox();
    for (const id of ORGS) createCompany(id, { name: id.split('-').map((w) => w[0]?.toUpperCase() + w.slice(1)).join(' ') }, sb.deirHome);
    codeRepo = gitRepo(sb, 'sinai-api');
    emptyRepo = path.join(sb.dir, 'northwind-web');
    fs.mkdirSync(path.join(emptyRepo, '.git'), { recursive: true });
  });
  after(() => sb.cleanup());

  const app = () => officeApp({ home: sb.deirHome, token });
  const get = (url: string) => app().request(`http://127.0.0.1${url}`, { headers });
  const post = (url: string, body: unknown) => app().request(`http://127.0.0.1${url}`, { method: 'POST', headers, body: JSON.stringify(body) });

  it('offers every organization the person owns (12 here), standalone, and the catalog size', async () => {
    const res = await get('/api/project-setup/options');
    assert.equal(res.status, 200);
    const body = (await res.json()) as { orgs: { id: string; name: string; projects: number }[]; can_standalone: boolean; catalog_total: number; host: string };
    assert.equal(body.orgs.length, 12);
    assert.equal(body.orgs.find((o) => o.id === 'red-sea-travel')?.name, 'Red Sea Travel');
    assert.equal(body.can_standalone, true);
    assert.equal(body.catalog_total, loadStacks().size);
    assert.ok(body.catalog_total >= 150, 'the whole catalog');
    const catalog = (await (await get('/api/stacks')).json()) as { total: number; layers: { stacks: unknown[] }[] };
    assert.equal(catalog.layers.reduce((n, l) => n + l.stacks.length, 0), catalog.total, 'the picker gets every stack');
  });

  it('validates a path and detects the stack of existing code', async () => {
    const v = (await (await post('/api/projects/validate-path', { path: codeRepo })).json()) as { exists: boolean; is_git_repo: boolean; registered: unknown[]; register_as: string };
    assert.equal(v.exists, true);
    assert.equal(v.is_git_repo, true);
    assert.deepEqual(v.registered, []);
    const d = await get(`/api/stacks/detect?path=${encodeURIComponent(codeRepo)}`);
    assert.equal(d.status, 200);
    const det = (await d.json()) as { detected: { id: string; evidence: string[] }[]; empty: boolean };
    assert.ok(det.detected.some((x) => x.id === 'laravel'));
    assert.equal(det.empty, false);
    assert.equal((await get(`/api/stacks/detect?path=${encodeURIComponent(path.join(sb.dir, 'nope'))}`)).status, 404);
    assert.equal((await get('/api/stacks/detect?path=relative/x')).status, 400);
    const empty = (await (await get(`/api/stacks/detect?path=${encodeURIComponent(emptyRepo)}`)).json()) as { empty: boolean; detected: unknown[] };
    assert.equal(empty.empty, true);
    assert.deepEqual(empty.detected, []);
  });

  it('suggests staff for an organization and a stack', async () => {
    const res = await get(`/api/project-setup/staff?org=sinai-soft&stack=${encodeURIComponent(JSON.stringify({ backend: ['laravel'] }))}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { staff: { role: string; suggested: boolean }[]; suggested: number };
    assert.ok(body.staff.find((s) => s.role === 'backend-builder')?.suggested);
    assert.equal((await get('/api/project-setup/staff?org=sinai-soft&stack=nope')).status, 400);
    assert.equal((await get(`/api/project-setup/staff?org=sinai-soft&stack=${encodeURIComponent(JSON.stringify({ backend: ['not-a-stack'] }))}`)).status, 400);
    assert.equal((await get('/api/project-setup/staff?org=missing')).status, 404);
  });

  it('creates an existing-code project in an organization with its detected stack', async () => {
    const det = (await (await get(`/api/stacks/detect?path=${encodeURIComponent(codeRepo)}`)).json()) as { stack: Record<string, string[]> };
    const stack = { ...det.stack, qa: [...(det.stack.qa ?? []), 'k6'] };
    const res = await post('/api/projects', { id: 'sinai-api', name: 'Sinai API', org: 'sinai-soft', status: 'active', repo: { path: codeRepo }, stack, notes: 'Sinai backend API' });
    assert.equal(res.status, 201, await res.clone().text());
    const entry = findProjectEntry('sinai-soft', 'sinai-api', sb.deirHome);
    assert.equal(entry?.name, 'Sinai API');
    assert.equal(entry?.cloned, true);
    assert.ok(entry?.stack?.backend?.includes('laravel'));
    assert.ok(entry?.stack?.qa?.includes('k6'));
    // The same folder and id are now taken.
    const again = (await (await post('/api/projects/validate-path', { path: codeRepo })).json()) as { registered: { org: string; id: string }[] };
    assert.deepEqual(again.registered, [{ org: 'sinai-soft', id: 'sinai-api', name: 'Sinai API' }]);
    const taken = (await (await get('/api/project-setup/id-taken?id=sinai-api')).json()) as { taken: boolean; scopes: string[] };
    assert.deepEqual(taken, { id: 'sinai-api', taken: true, scopes: ['sinai-soft'] });
    // "deir init" with the line the screen shows sets it up.
    const init = deir(sb, ['init', '--company', 'sinai-soft', '--project', 'sinai-api', '--name', 'Sinai API'], { cwd: codeRepo });
    assert.equal(init.status, 0, init.stderr);
  });

  it('creates a new, empty project with a picked stack, and one left to Imhotep (standalone)', async () => {
    const picked = await post('/api/projects', { id: 'northwind-web', name: 'Northwind web', org: 'northwind', status: 'new', repo: { path: emptyRepo }, stack: { frontend: ['nextjs', 'tailwind'], qa: ['vitest', 'playwright'] } });
    assert.equal(picked.status, 201, await picked.clone().text());
    const e = findProjectEntry('northwind', 'northwind-web', sb.deirHome);
    assert.equal(e?.status, 'new');
    assert.deepEqual(e?.stack?.frontend, ['nextjs', 'tailwind']);
    const init = deir(sb, ['init', '--company', 'northwind', '--project', 'northwind-web', '--new', '--stack', 'frontend=nextjs,tailwind;qa=vitest,playwright'], { cwd: emptyRepo });
    assert.equal(init.status, 0, init.stderr);

    const later = path.join(sb.dir, 'later-app');
    const imhotep = await post('/api/projects', { id: 'later-app', name: 'Later app', org: null, status: 'new', repo: { url: 'https://github.com/example/later-app' } });
    assert.equal(imhotep.status, 201, await imhotep.clone().text());
    const s = findProjectEntry(null, 'later-app', sb.deirHome);
    assert.equal(s?.status, 'new');
    assert.equal(s?.stack, undefined, 'no stack: Imhotep proposes it after "deir init --new"');
    assert.equal(s?.cloned, false);
    // After cloning, init leaves the stack to the architect, whose proposal is an approval.
    fs.mkdirSync(path.join(later, '.git'), { recursive: true });
    assert.equal(deir(sb, ['init', '--project', 'later-app', '--new'], { cwd: later }).status, 0);
    const proposed = deir(sb, ['stack', 'propose', '--stack', 'frontend=react;backend=laravel'], { cwd: later });
    assert.equal(proposed.status, 0, proposed.stderr);
    const approvals = (await (await get('/api/approvals?status=pending')).json()) as { kind: string; project: string }[];
    assert.ok(approvals.some((a) => a.kind === 'stack' && a.project === 'later-app'));
  });

  it('refuses people who cannot add projects', async () => {
    const owner = createUser({ name: 'Owner', email: 'owner@example.com', password: 'owner-password-1', workspaceOwner: true }, sb.deirHome);
    const admin = createUser({ name: 'Ada', email: 'ada@example.com', password: 'admin-password-1' }, sb.deirHome);
    const orgOwner = createUser({ name: 'Olga', email: 'olga@example.com', password: 'olga-password-1' }, sb.deirHome);
    setMember('sinai-soft', admin.id, 'admin', sb.deirHome);
    setMember('nile-labs', orgOwner.id, 'owner', sb.deirHome);
    const server = officeApp({ home: sb.deirHome, mode: 'server' });
    const req = (url: string, id: string, body?: unknown) =>
      server.request(`http://office.test${url}`, {
        method: body ? 'POST' : 'GET',
        headers: { cookie: `deir_session=${createSession(id, sb.deirHome).token}`, origin: 'http://office.test', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    assert.equal((await req('/api/project-setup/options', owner.id)).status, 200);
    assert.equal((await req('/api/project-setup/options', admin.id)).status, 403, 'an admin does not manage the organization');
    assert.equal((await req('/api/projects/validate-path', admin.id, { path: codeRepo })).status, 403);
    assert.equal((await req(`/api/stacks/detect?path=${encodeURIComponent(codeRepo)}`, admin.id)).status, 403);
    const olga = (await (await req('/api/project-setup/options', orgOwner.id)).json()) as { orgs: { id: string }[]; can_standalone: boolean };
    assert.deepEqual(olga.orgs.map((o) => o.id), ['nile-labs']);
    assert.equal(olga.can_standalone, false);
    assert.equal((await req('/api/projects/validate-path', orgOwner.id, { path: codeRepo, org: 'sinai-soft' })).status, 403);
    assert.equal((await req('/api/projects/validate-path', orgOwner.id, { path: codeRepo, org: 'none' })).status, 403);
    assert.equal((await req('/api/projects/validate-path', orgOwner.id, { path: codeRepo, org: 'nile-labs' })).status, 200);
  });
});
