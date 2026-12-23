import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { officeApp } from './office-app.js';
import { importWorkspace, listCompanies, listProjects, loadCompany, loadWorkspaceFile, parseWorkspace, allProjectRoots } from '@deir/core';
import { deir, gitRepo, sandbox, writeFiles, type Sandbox } from './helpers.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const WORKSPACE = `organizations:
  - id: northwind
    name: Northwind
    git_owner: someone
    projects:
      - id: site
        name: Site
        status: planned
        repo: { url: https://git.example.com/someone/site }
        notes: repo url to-confirm
        stack:
          frontend: [react, inertia, tailwind, typescript, a11y]
          backend: [laravel]
          database: [mysql]
  - id: sinai-soft
    name: Sinai Soft
    projects:
      - id: api
        name: API
        repo: { path: ./api }
`;

describe('workspace import', () => {
  let sb: Sandbox;
  let file: string;
  before(() => {
    sb = sandbox();
    file = path.join(sb.dir, 'ws', 'workspace.yaml');
    writeFiles(path.join(sb.dir, 'ws'), { 'workspace.yaml': WORKSPACE });
  });
  after(() => sb.cleanup());

  it('registers a planned project with only a URL as not cloned yet, and importing again changes no file', () => {
    const r = importWorkspace(loadWorkspaceFile(file), sb.deirHome);
    assert.deepEqual(r.organizations, [{ id: 'northwind', change: 'created' }, { id: 'sinai-soft', change: 'created' }]);
    const site = r.projects.find((p) => p.id === 'site');
    assert.equal(site?.state, 'not cloned yet');
    assert.equal(site?.status, 'planned');
    assert.equal(r.projects.find((p) => p.id === 'api')?.state, 'path not found');
    assert.deepEqual(listCompanies(sb.deirHome), ['northwind', 'sinai-soft']);
    assert.equal(loadCompany('northwind', sb.deirHome).name, 'Northwind');
    const [entry] = listProjects('northwind', sb.deirHome);
    assert.equal(entry?.path, '');
    assert.equal(entry?.cloned, false);
    assert.equal(entry?.url, 'https://git.example.com/someone/site');
    assert.deepEqual(entry?.stack?.frontend, ['react', 'inertia', 'tailwind', 'typescript', 'a11y']);
    assert.equal(fs.readFileSync(path.join(sb.deirHome, 'companies', 'northwind', 'company.yaml'), 'utf8').match(/git_owner: someone/)?.length, 1);
    assert.deepEqual(allProjectRoots(sb.deirHome, ['northwind', 'sinai-soft']), [], 'not-cloned projects never resolve against the cwd');

    const snapshot = () => {
      const out: Record<string, string> = {};
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else out[path.relative(sb.deirHome, p)] = fs.readFileSync(p, 'utf8');
        }
      };
      walk(sb.deirHome);
      return out;
    };
    const before = snapshot();
    const again = importWorkspace(loadWorkspaceFile(file), sb.deirHome);
    assert.ok(again.organizations.every((o) => o.change === 'unchanged'));
    assert.ok(again.projects.every((p) => p.change === 'unchanged'));
    assert.deepEqual(snapshot(), before, 'a second import changes no file');
  });

  it('keeps the path "deir init" wrote, and reports the clone state', () => {
    const repo = gitRepo(sb, path.join('ws', 'api'));
    const init = deir(sb, ['init', '--company', 'sinai-soft', '--project', 'api', '--no-githooks'], { cwd: repo });
    assert.equal(init.status, 0, init.stderr);
    const r = importWorkspace(loadWorkspaceFile(file), sb.deirHome);
    assert.equal(r.projects.find((p) => p.id === 'api')?.state, 'initialized');
    const api = listProjects('sinai-soft', sb.deirHome).find((p) => p.id === 'api');
    assert.equal(api?.path, repo);
    assert.equal(api?.status, 'active');
  });

  it('the office lists a not-cloned project and answers 409 for its details', async () => {
    const app = officeApp({ home: sb.deirHome, token: 'workspace-token-0123456789' });
    const headers = { 'x-deir-token': 'workspace-token-0123456789' };
    const companies = (await (await app.request('http://127.0.0.1/api/companies', { headers })).json()) as { id: string; projects: { id: string; cloned: boolean }[] }[];
    assert.equal(companies.find((c) => c.id === 'northwind')?.projects[0]?.cloned, false);
    assert.equal((await app.request('http://127.0.0.1/api/companies/northwind/projects/site', { headers })).status, 409);
  });

  it('refuses a bad file as a whole', () => {
    assert.throws(
      () => parseWorkspace({ organizations: [{ id: 'Bad Id', projects: [{ id: 'x', status: 'someday', stack: { backend: ['react'] } }] }] }),
      (e: Error) => /lowercase/.test(e.message) && /status/.test(e.message) && /belongs to frontend/.test(e.message),
    );
  });

  it('deir workspace import loads the example file', () => {
    const example = path.join(REPO_ROOT, 'docs', 'workspace.example.yaml');
    const ws = loadWorkspaceFile(example);
    assert.deepEqual(ws.organizations.map((o) => o.id), ['acme', 'acme-labs']);
    const r = deir(sb, ['workspace', 'import', example], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /acme: created/);
    assert.match(r.stdout, /acme-api \(planned\): created, not cloned yet/);
    const again = deir(sb, ['workspace', 'import', example], { cwd: sb.dir });
    assert.match(again.stdout, /acme: unchanged/);
  });
});
