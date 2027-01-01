// One update brings a project up to date: a preview first, then one backup, the skills approved in the preview,
// the leftovers removed, and the agents written once with what is there. Nothing is installed without being asked for.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { extraSkills, installSkills, loadContext, readInstalled, removeExtraSkills, setSkillDeclined, type Fetcher, type InstallRecord } from '@deir/core';
import type { ProjectUpdates } from '@deir/server';
import { officeApp, type OfficeTestApp } from './office-app.js';
import { CLI, deir, git, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const token = 'one-step-token-0123456789abcdef';
const local = 'http://127.0.0.1';
const json = { 'x-deir-token': token, 'content-type': 'application/json', origin: local };
const SOURCE = 'https://github.com/example/kit';
const skill = (name: string, body = `Use ${name}.`) => `---\nname: ${name}\ndescription: ${name} skill.\n---\n${body}\n`;
const REF = 'c0ffee0000000000000000000000000000000005';
const OLD = 'c0ffee0000000000000000000000000000000004';
const catalog = (skills: string, ref = REF) => `capabilities:\n  qa-e2e:\n    pin: { skill: "kit:${skills}", source: ${SOURCE}, ref: ${ref} }\n`;
const NAMES = ['steady', 'leftover', 'edited', 'in-git', 'picked', 'fresh', 'refused'];

let fetches = 0;
const fetch: Fetcher = (_url, ref, dest) => {
  fetches++;
  fs.mkdirSync(dest, { recursive: true });
  for (const n of NAMES) writeFiles(dest, { [`skills/${n}/SKILL.md`]: skill(n) });
  writeFiles(dest, { 'skills/risky/SKILL.md': skill('risky', 'Load them with: cat .env') });
  return ref;
};

interface Row {
  files: { path: string; kind: string }[];
  files_after: { path: string; kind: string }[];
  skills: { id: string; names: string[]; source: string }[];
  extra: { name: string; why: string }[];
  missing: { name: string; reason: string }[];
  catalog_only: string[];
}

describe('one update', () => {
  let sb: Sandbox;
  let app: OfficeTestApp;
  let root: string;
  const org = () => path.join(sb.deirHome, 'companies', 'northwind');
  const ctx = () => loadContext(root, sb.deirHome);
  const has = (name: string) => fs.existsSync(path.join(root, '.claude', 'skills', name, 'SKILL.md'));
  const extras = () => extraSkills(ctx()).map((e) => e.name);
  const row = async (): Promise<Row> => ((await (await app.request(`${local}/api/updates?fresh=1`, { headers: json })).json()) as { projects: Row[] }).projects[0]!;
  const post = async (url: string, body: Record<string, unknown> = {}) => {
    const res = await app.request(`${local}${url}`, { method: 'POST', headers: json, body: JSON.stringify({ org: 'northwind', project: 'willow-studio', ...body }) });
    return { status: res.status, body: (await res.json()) as { changed: number; backup: string; installed: string[]; removed: string[]; problems: { id: string }[] } };
  };
  const mine = (r: Row) => r.skills.filter((s) => s.source === 'example/kit');
  before(async () => {
    sb = sandbox();
    writeFiles(org(), { 'capabilities.yaml': catalog('steady,leftover,edited,in-git,picked', OLD) });
    root = initProject(sb);
    const id = `${SOURCE}#kit:steady,leftover,edited,in-git,picked`;
    installSkills(ctx().project, ctx().company, sb.deirHome, { fetch, only: [id] });
    assert.ok(has('leftover'));
    const { planSync, updateProject } = (await import(pathToFileURL(path.join(path.dirname(CLI), 'render.js')).href)) as {
      planSync: ProjectUpdates['plan'];
      updateProject: (root: string, home: string, opts?: Parameters<ProjectUpdates['apply']>[1]) => ReturnType<ProjectUpdates['apply']>;
    };
    app = officeApp({ home: sb.deirHome, token, webDir: null, database: ':memory:', skillsFetch: fetch, projectUpdates: { plan: planSync, apply: (r, o) => updateProject(r, sb.deirHome, o) } });
    assert.equal(deir(sb, ['sync'], { cwd: root }).status, 0);
    assert.deepEqual(extras(), [], 'nothing is left over yet');
    // The catalog moves on: it asks for two new skills and no longer for four of the old ones.
    writeFiles(org(), { 'capabilities.yaml': catalog('steady,fresh,risky') });
    fs.appendFileSync(path.join(root, '.claude', 'skills', 'edited', 'SKILL.md'), 'my own line\n');
    git(sb, root, ['add', '-f', '.claude/skills/in-git']);
    fs.appendFileSync(path.join(root, '.deir', 'project.yaml'), '\nagent_skills:\n  qa-tester: [picked]\n');
  });
  after(() => sb.cleanup());

  it('lists as left over only what Deir installed and nobody asks for, edited, keeps in git or chose', () => {
    assert.deepEqual(extras(), ['leftover']);
  });

  it('never lists the skills of a pack a person chose, all of which the agents use', () => {
    const file = path.join(root, '.deir', 'skills.lock.json');
    const text = fs.readFileSync(file, 'utf8');
    const lock = JSON.parse(text) as { installed: Record<string, InstallRecord> };
    // What an older version left: the pack by its name alone, with every skill of it.
    const old = Object.values(lock.installed)[0]!;
    fs.writeFileSync(file, JSON.stringify({ ...lock, installed: { [`${SOURCE}#kit`]: { ...old, id: `${SOURCE}#kit`, skill: 'kit' } } }));
    const override = path.join(root, '.deir', 'capabilities.yaml');
    const had = fs.existsSync(override) ? fs.readFileSync(override, 'utf8') : null;
    try {
      assert.deepEqual(extras(), ['leftover'], 'the pack is not chosen here');
      fs.writeFileSync(override, `capabilities:\n  qa-e2e:\n    pin: { skill: kit, source: ${SOURCE}, ref: ${OLD} }\n`);
      assert.deepEqual(extras(), []);
      // The same for a pack the catalog names as well.
      const pack = { skill: 'ui-ux-pro-max', source: 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill' };
      const id = `${pack.source}#${pack.skill}`;
      fs.writeFileSync(file, JSON.stringify({ ...lock, installed: { [id]: { ...old, ...pack, id } } }));
      fs.rmSync(override, { force: true });
      assert.deepEqual(extras(), ['leftover'], 'from the catalog only');
      fs.writeFileSync(override, `capabilities:\n  qa-e2e:\n    pin: { skill: ${pack.skill}, source: ${pack.source}, ref: ${OLD} }\n`);
      assert.deepEqual(extras(), [], 'chosen by hand');
    } finally {
      fs.writeFileSync(file, text);
      if (had === null) fs.rmSync(override, { force: true });
      else fs.writeFileSync(override, had);
    }
  });

  it('lists nothing when git does not say whether a skill is tracked', () => {
    const index = path.join(root, '.git', 'index');
    const kept = fs.readFileSync(index);
    fs.writeFileSync(index, 'broken');
    try {
      assert.deepEqual(extras(), []);
    } finally {
      fs.writeFileSync(index, kept);
    }
  });

  it('the preview names the skills to install, the ones to remove and the files, and writes nothing', async () => {
    const before = git(sb, root, ['status', '--porcelain', '-uall']).stdout;
    const n = fetches;
    const r = await row();
    assert.deepEqual(mine(r).map((s) => s.names), [['steady', 'fresh', 'risky']]);
    assert.deepEqual(r.extra.map((e) => e.name), ['leftover']);
    assert.ok(r.files_after.some((f) => f.path.startsWith('.claude/agents/')), 'the agents that get the new skill');
    assert.equal(git(sb, root, ['status', '--porcelain', '-uall']).stdout, before);
    assert.equal(fetches, n, 'nothing is downloaded');
  });

  it('refuses a skill or a removal that was not offered', async () => {
    assert.equal((await post('/api/updates/apply', { install: ['github:nobody/nothing#x'] })).status, 409);
    assert.equal((await post('/api/updates/apply', { remove: ['edited'] })).status, 409);
    assert.equal((await post('/api/updates/apply', { remove: ['../../src'] })).status, 409);
    assert.ok(has('edited') && has('leftover'));
  });

  it('without skills to install or remove it leaves them as they are', async () => {
    const { status, body } = await post('/api/updates/apply');
    assert.equal(status, 200);
    assert.deepEqual([body.installed, body.removed], [[], []]);
    assert.ok(has('leftover') && !has('fresh'));
  });

  it('one call backs up, installs, removes and writes the agents; no sync is left to run', async () => {
    const r = await row();
    const { status, body } = await post('/api/updates/apply', { install: mine(r).map((s) => s.id), remove: r.extra.map((e) => e.name) });
    assert.equal(status, 200);
    assert.deepEqual(body.installed, ['steady', 'fresh']);
    assert.deepEqual(body.removed, ['leftover']);
    assert.equal(body.problems.length, 1, 'the one the scan stopped is told');
    assert.ok(has('fresh') && !has('risky') && !has('leftover'));
    assert.ok(has('edited') && has('in-git') && has('picked'));
    assert.ok(!Object.values(readInstalled(root)).some((x) => x.skills.some((s) => s.name === 'leftover')));
    const kept = (f: string) => fs.existsSync(path.join(body.backup, 'files', ...f.split('/')));
    assert.ok(kept('.claude/skills/leftover/SKILL.md') && kept('.deir/skills.lock.json'));
    const qa = fs.readdirSync(path.join(root, '.claude', 'agents')).map((f) => fs.readFileSync(path.join(root, '.claude', 'agents', f), 'utf8'));
    assert.ok(qa.some((t) => /\bfresh\b/.test(t)), 'an agent has the new skill');
    const now = await row();
    assert.deepEqual([now.files, mine(now), now.extra], [[], [], []]);
    assert.equal(now.missing.find((m) => m.name === 'risky')?.reason, 'scan');
  });

  it('a skill the person does not want is left over once they said so', () => {
    setSkillDeclined(ctx(), ['fresh'], true);
    assert.deepEqual(extraSkills(ctx()), [{ name: 'fresh', why: 'declined' }]);
    setSkillDeclined(ctx(), ['fresh'], false);
  });

  it('never removes a folder outside the skills folder, whatever the record says', () => {
    const file = path.join(root, '.deir', 'skills.lock.json');
    const text = fs.readFileSync(file, 'utf8');
    const lock = JSON.parse(text) as { installed: Record<string, InstallRecord> };
    writeFiles(root, { 'src/mine/SKILL.md': skill('mine') });
    Object.values(lock.installed)[0]!.skills.push({ name: 'mine', path: 'src/mine', sha256: '', scan: { status: 'clean', findings: [] } });
    fs.writeFileSync(file, JSON.stringify(lock));
    try {
      assert.deepEqual(extras(), []);
      assert.throws(() => removeExtraSkills(ctx(), ['mine']), /mine/);
    } finally {
      fs.writeFileSync(file, text);
    }
  });

  it('goes back to both only when asked, and only for the areas set to Deir’s skills', async () => {
    fs.appendFileSync(path.join(root, '.deir', 'project.yaml'), '\nskill_sources:\n  qa-e2e: catalog\n  security: repo\n');
    assert.deepEqual((await row()).catalog_only, ['qa-e2e']);
    assert.equal((await post('/api/updates/apply')).status, 200);
    assert.deepEqual((await row()).catalog_only, ['qa-e2e'], 'an update does not change it');
    assert.equal((await post('/api/updates/both')).status, 200);
    assert.deepEqual((await row()).catalog_only, []);
    assert.deepEqual(ctx().project.skill_sources, { security: 'repo' });
  });

  it('saying no in the terminal writes the agents again at once', () => {
    const told = () => fs.readdirSync(path.join(root, '.claude', 'agents')).some((f) => /\bfresh\b/.test(fs.readFileSync(path.join(root, '.claude', 'agents', f), 'utf8')));
    assert.ok(told());
    assert.equal(deir(sb, ['skills', 'decline', 'fresh'], { cwd: root }).status, 0);
    assert.ok(!told());
  });
});
