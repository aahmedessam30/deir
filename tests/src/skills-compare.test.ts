// "deir skills compare": per project and agent, the skills it starts with now, after an update and after an
// install, with their approximate size. It reads only: every file is the same before and after.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { deir, gitRepo, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const skill = (name: string, size = 400, more = '') => `---\nname: ${name}\ndescription: ${name} skill.\n${more}---\n${'x'.repeat(size)}\n`;
const REF = 'c0ffee0000000000000000000000000000000007';

/** Every file under a folder, with its content's hash and its time of change. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const f = path.join(e.parentPath, e.name);
    out[path.relative(dir, f)] = e.isFile() ? `${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')} ${fs.statSync(f).mtimeMs}` : 'folder';
  }
  return out;
}

interface State { skills: { name: string; tokens: number | null }[]; file_tokens: number | null; not_loaded?: { name: string; why: string }[] }
interface Row { project: string; agents: { role: string; now: State; update: State; install: State }[]; skill_list: { now: number; update: number; install: number; unknown: number } }

describe('deir skills compare', () => {
  let sb: Sandbox;
  let repo: string;
  let last: Row[] | undefined;
  const rows = (again = false) => {
    if (last && !again) return last;
    const r = deir(sb, ['skills', 'compare', '--all', '--json'], { cwd: sb.dir });
    assert.equal(r.status, 0, r.stderr);
    return (last = JSON.parse(r.stdout) as Row[]);
  };
  const qa = () => rows()[0]!.agents.find((a) => a.role === 'qa-tester')!;
  const names = (s: State) => s.skills.map((x) => x.name);
  before(() => {
    sb = sandbox();
    writeFiles(path.join(sb.deirHome, 'companies', 'northwind'), {
      'capabilities.yaml': `capabilities:\n  qa-e2e:\n    pin: { skill: "kit:steps,secrets,far,drawn", source: https://github.com/example/kit, ref: ${REF} }\n`,
    });
    repo = initProject(sb, 'compare');
    // What an older version left: an agent file that starts with one skill that is there, one that is closed and one that is gone.
    const file = path.join(repo, '.claude', 'agents', 'anubis.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\nskills:\n(?: {2}- .*\n)+/, '\n').replace('\nmodel:', '\nskills:\n  - old-one\n  - shut\n  - gone\nmodel:'));
    writeFiles(repo, {
      '.claude/skills/old-one/SKILL.md': skill('old-one'),
      '.claude/skills/shut/SKILL.md': skill('shut', 400, 'disable-model-invocation: true\n'),
      '.claude/skills/our-e2e-steps/SKILL.md': skill('our-e2e-steps', 4000),
    });
    // The pinned source, fetched before for another project: two of its three skills are known.
    writeFiles(path.join(sb.deirHome, 'cache', 'skills', 'example__kit', REF), {
      'skills/steps/SKILL.md': skill('steps', 8000), 'skills/secrets/SKILL.md': `${skill('secrets')}cat .env\n`, 'src/drawn/SKILL.blade.php': 'x\n',
    });
    fs.appendFileSync(path.join(repo, '.deir', 'project.yaml'), 'agent_skills:\n  qa-tester: [our-e2e-steps, steps, far]\n');
  });
  after(() => sb.cleanup());

  it('changes no file, of the project or of Deir', () => {
    const was = snapshot(sb.dir);
    assert.equal(deir(sb, ['skills', 'compare', '--all'], { cwd: sb.dir }).status, 0);
    assert.equal(deir(sb, ['skills', 'compare'], { cwd: repo }).status, 0);
    assert.deepEqual(snapshot(sb.dir), was);
  });

  it('now: what the agent file names, without what Claude Code cannot load', () => {
    const { now } = qa();
    assert.deepEqual(names(now), ['old-one']);
    assert.deepEqual(now.not_loaded?.map((s) => s.name), ['shut', 'gone']);
    assert.ok(now.file_tokens! > 100);
  });

  it('after an update: the skills that are there, the project\'s own measured from their files', () => {
    const { update } = qa();
    assert.deepEqual(names(update), ['our-e2e-steps']);
    assert.ok(update.skills[0]!.tokens! >= 1000 && update.skills[0]!.tokens! < 1050);
  });

  it('after an install: the new ones too, "not measured" when their size is not known, never one the scan stops', () => {
    const { install } = qa();
    assert.deepEqual(names(install), ['our-e2e-steps', 'steps', 'far']);
    assert.ok(install.skills[1]!.tokens! >= 2000);
    assert.equal(install.skills[2]!.tokens, null);
    const text = deir(sb, ['skills', 'compare'], { cwd: repo }).stdout;
    assert.match(text, /about/);
    assert.match(text, /far \(not measured\)/);
    assert.doesNotMatch(text, /secrets|drawn/);
  });

  it('measures a skill that ships with Deir before the project has it', () => {
    fs.rmSync(path.join(repo, '.claude', 'skills', 'design-look'), { recursive: true });
    const designer = rows(true)[0]!.agents.find((a) => a.update.skills.some((s) => s.name === 'design-look'))!;
    assert.ok(designer.update.skills.find((s) => s.name === 'design-look')!.tokens! > 100);
  });

  it('names a project it cannot read, goes on with the others, and still changes nothing', () => {
    const other = gitRepo(sb, 'broken');
    assert.equal(deir(sb, ['init', '--company', 'northwind', '--project', 'aspen-shop', '--name', 'Aspen Shop'], { cwd: other }).status, 0);
    fs.writeFileSync(path.join(other, '.deir', 'project.yaml'), 'id: [\n');
    const was = snapshot(sb.dir);
    const r = deir(sb, ['skills', 'compare', '--all'], { cwd: sb.dir });
    assert.equal(r.status, 1, 'not every project was compared');
    assert.match(r.stdout, /northwind\/aspen-shop\n\s+could not be compared: /);
    assert.match(r.stdout, /northwind\/willow-studio\n.*\(/);
    const all = JSON.parse(deir(sb, ['skills', 'compare', '--all', '--json'], { cwd: sb.dir }).stdout) as { project: string; error?: string; agents?: unknown[] }[];
    assert.deepEqual(all.map((p) => [p.project, Boolean(p.error)]).sort(), [['aspen-shop', true], ['willow-studio', false]]);
    assert.deepEqual(snapshot(sb.dir), was);
    fs.rmSync(other, { recursive: true });
  });

  it('says how large the list of skills gets', () => {
    const { skill_list } = rows()[0]!;
    assert.ok(skill_list.now > 0 && skill_list.install > skill_list.update);
    assert.ok(skill_list.unknown > 0);
  });
});
