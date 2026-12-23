// Projects behind this version of Deir: what an update would change (nothing written), the update with its
// backup, the skills that are missing, who may update, and "deir sync --all".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { recordSession, updateBackupsDir } from '@deir/core';
import type { ProjectUpdates } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { CLI, deir, git, initProject, sandbox, type Sandbox } from './helpers.js';

const token = 'updates-token-0123456789abcdef';
const local = 'http://127.0.0.1';
const json = { 'x-deir-token': token, 'content-type': 'application/json', origin: local };

interface Row {
  id: string;
  org: string | null;
  files: { path: string; kind: string }[];
  agents: { added: string[]; updated: string[]; removed: string[] };
  skills: { id: string; source: string }[];
  open_sessions: number;
  can_update: boolean;
}
interface List {
  counts: { projects: number; outdated: number; missing_skills: number };
  projects?: Row[];
}

describe('projects behind this version of Deir', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  const agents = () => path.join(root, '.claude', 'agents');
  const read = (f: string) => fs.readFileSync(path.join(root, ...f.split('/')), 'utf8');
  const list = async (url = '/api/updates?fresh=1'): Promise<List> => {
    const res = await app.request(`${local}${url}`, { headers: json });
    assert.equal(res.status, 200);
    return (await res.json()) as List;
  };
  const row = async () => (await list()).projects![0]!;

  /** Make the project look like an older Deir rendered it: one agent missing, one old, one retired. */
  function age(): void {
    fs.rmSync(path.join(agents(), 'khepri.md'));
    fs.appendFileSync(path.join(agents(), 'ptah.md'), '\nan older line\n');
    fs.writeFileSync(path.join(agents(), 'oldone.md'), read('.claude/agents/ptah.md'));
  }

  before(async () => {
    sb = sandbox();
    root = initProject(sb);
    const { planSync, updateProject } = (await import(pathToFileURL(path.join(path.dirname(CLI), 'render.js')).href)) as { planSync: ProjectUpdates['plan']; updateProject: (root: string, home: string) => ReturnType<ProjectUpdates['apply']> };
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', projectUpdates: { plan: planSync, apply: (r) => updateProject(r, sb.deirHome) } });
  });
  after(() => sb.cleanup());

  it('a project just set up is up to date, also after git changed its line endings; its skills are missing', async () => {
    fs.writeFileSync(path.join(agents(), 'ptah.md'), read('.claude/agents/ptah.md').replace(/\n/g, '\r\n'));
    const { counts, projects } = await list();
    assert.deepEqual(projects![0]!.files, []);
    assert.ok(projects![0]!.skills.length > 0);
    assert.deepEqual(counts, { projects: 1, outdated: 0, missing_skills: 1 });
  });

  it('says what an update changes without writing, then updates it with a backup and leaves the code alone', async () => {
    age();
    recordSession(root, { id: 'open-1', kind: 'horus', role: 'chief-of-staff', cwd: root });
    const code = git(sb, root, ['status', '--porcelain', '--', 'composer.json', 'package.json']).stdout;
    const before = await row();
    assert.deepEqual(before.agents, { added: ['Khepri'], updated: ['Ptah'], removed: ['Oldone'] });
    assert.equal(before.open_sessions, 1);
    assert.ok(!fs.existsSync(path.join(agents(), 'khepri.md')), 'looking writes nothing');

    const res = await app.request(`${local}/api/updates/apply`, { method: 'POST', headers: json, body: JSON.stringify({ org: 'northwind', project: 'willow-studio' }) });
    assert.equal(res.status, 200);
    const done = (await res.json()) as { changed: number; backup: string };
    assert.equal(done.changed, 3);
    assert.match(fs.readFileSync(path.join(done.backup, 'files', '.claude', 'agents', 'ptah.md'), 'utf8'), /an older line/);
    assert.ok(fs.existsSync(path.join(done.backup, 'files', '.claude', 'agents', 'oldone.md')), 'a removed file is kept too');
    assert.ok(fs.existsSync(path.join(agents(), 'khepri.md')) && !fs.existsSync(path.join(agents(), 'oldone.md')));
    assert.deepEqual((await row()).files, []);
    assert.equal(git(sb, root, ['status', '--porcelain', '--', 'composer.json', 'package.json']).stdout, code);
  });

  it('refuses an update with no project or an unknown one, and ?counts=1 leaves the projects out', async () => {
    for (const [body, status] of [[{}, 400], [{ org: 'northwind', project: 'nope' }, 404]] as const)
      assert.equal((await app.request(`${local}/api/updates/apply`, { method: 'POST', headers: json, body: JSON.stringify(body) })).status, status);
    assert.equal((await list('/api/updates?counts=1')).projects, undefined);
  });

  it('deir sync --all says what would change, updates every project, and is not for agents', () => {
    age();
    const dry = deir(sb, ['sync', '--org', 'northwind', '--dry-run'], { cwd: sb.dir });
    assert.match(dry.stdout, /northwind\/willow-studio: 3 files would change/);
    assert.match(dry.stdout, /add +\.claude\/agents\/khepri\.md/);
    assert.equal(deir(sb, ['sync', '--all'], { cwd: sb.dir, env: { CLAUDECODE: '1' } }).status, 3);
    assert.ok(!fs.existsSync(path.join(agents(), 'khepri.md')), 'neither wrote anything');
    const backups = fs.readdirSync(updateBackupsDir(sb.deirHome)).length;
    const run = deir(sb, ['sync', '--all'], { cwd: sb.dir });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /1 project: 1 updated/);
    assert.equal(fs.readdirSync(updateBackupsDir(sb.deirHome)).length, backups + 1);
    assert.match(deir(sb, ['sync', '--all'], { cwd: sb.dir }).stdout, /willow-studio: up to date/);
  });
});
