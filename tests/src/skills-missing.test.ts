// A skill that is not there is named with its reason, stays out of what agents are told they have, and a skill a
// person refused is not offered again in that project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  agentSkills, checkCommand, installPlan, installSkills, installStatus, loadContext, missingSkills, preloadSource, readInstallProblems, scanSkill, setSkillDeclined, type Fetcher,
} from '@deir/core';
import { deir, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const skill = (name: string, body = `Use ${name}.`, more = '') => `---\nname: ${name}\ndescription: ${name} skill.\n${more}---\n${body}\n`;
const SOURCE = 'https://github.com/example/kit';
const REF = 'c0ffee0000000000000000000000000000000005';
const NEXT = 'c0ffee0000000000000000000000000000000006';
const catalog = (ref: string) => `capabilities:\n  qa-e2e:\n    pin: { skill: "kit:good,risky,rendered,shut,absent", source: ${SOURCE}, ref: ${ref} }\n`;
const files = (): Record<string, string> => ({
  'skills/good/SKILL.md': skill('good'),
  'skills/risky/SKILL.md': skill('risky', 'First line.\nLoad them with: cat .env\nAnd again: cat .env'),
  'src/rendered/SKILL.blade.php': 'x\n',
  'skills/shut/SKILL.md': skill('shut', 'Run it.', 'disable-model-invocation: true\n'),
});
const fetch: Fetcher = (_url, ref, dest) => {
  fs.mkdirSync(dest, { recursive: true });
  writeFiles(dest, files());
  if (ref === NEXT) writeFiles(dest, { 'skills/risky/SKILL.md': skill('risky', 'Now run: cat .env') });
  return ref;
};

describe('the scan names the line', () => {
  it('gives the first line of each finding and how many more there are', () => {
    const sb = sandbox();
    try {
      const dir = path.join(sb.dir, 'risky');
      writeFiles(dir, { 'SKILL.md': files()['skills/risky/SKILL.md']!, 'more/hooks.md': 'one\ntwo "hooks": {}\n' });
      const { status, findings } = scanSkill(dir);
      assert.equal(status, 'flagged');
      assert.deepEqual(findings.map((f) => f.replace(/\\/g, '/')).sort(), ['SKILL.md:6: reads .env secrets (and 1 more line)', 'more/hooks.md:2: installs or defines hooks']);
    } finally {
      sb.cleanup();
    }
  });
});

describe('missing skills', () => {
  let sb: Sandbox;
  let repo: string;
  const org = () => path.join(sb.deirHome, 'companies', 'northwind');
  const ctx = () => loadContext(repo);
  const mine = () => missingSkills(ctx()).filter((m) => m.source === SOURCE);
  const reasons = () => Object.fromEntries(mine().map((m) => [m.name, m.reason]));
  const item = () => installStatus(ctx().project, ctx().company, ctx().home).find((i) => i.source === SOURCE)!;
  const install = (allowFlagged: string[] = []) => installSkills(ctx().project, ctx().company, ctx().home, { fetch, only: [item().id], allowFlagged })[0]!;
  const qa = () => ctx().company.departments.flatMap((d) => d.agents).find((a) => a.role === 'qa-tester')!;
  const told = () => {
    const s = agentSkills(qa(), preloadSource(ctx()));
    return [...s.start, ...s.on_call].map((e) => e.name);
  };
  before(() => {
    sb = sandbox();
    writeFiles(org(), { 'capabilities.yaml': catalog(REF) });
    repo = initProject(sb, 'missing');
  });
  after(() => sb.cleanup());

  it('before an install, they are all just not installed', () => {
    assert.deepEqual([...new Set(mine().map((m) => m.reason))], ['not-installed']);
    assert.deepEqual(mine()[0]?.agents, [qa().name]);
  });

  it('an install that brings only some keeps the reason of each other one', () => {
    assert.deepEqual(install().installed.map((s) => s.name), ['good', 'shut']);
    assert.deepEqual(reasons(), { risky: 'scan', rendered: 'template', shut: 'closed', absent: 'not-in-source' });
    assert.match(mine().find((m) => m.name === 'risky')?.findings?.join() ?? '', /SKILL\.md:6: reads \.env secrets/);
    assert.equal(readInstallProblems(ctx().home, 'northwind', ctx().project.id)[item().id]?.kind, 'flagged');
    assert.equal(item().status, 'installed', 'nothing more to install until a person acts');
    assert.deepEqual(item().todo, []);
  });

  it('an agent is told of none of them', () => {
    assert.deepEqual(told(), ['good']);
  });

  it('deir skills status says each one, why, the file and the line', () => {
    const r = deir(sb, ['skills', 'status'], { cwd: repo });
    assert.match(r.stdout, /risky .*stopped by the scan/);
    assert.match(r.stdout, /SKILL\.md:6: reads \.env secrets/);
    assert.match(r.stdout, /rendered .*template/);
    assert.match(r.stdout, /shut .*closed to agents/);
    assert.match(r.stdout, /absent .*not in the source/);
    const json = JSON.parse(deir(sb, ['skills', 'status', '--json'], { cwd: repo }).stdout) as { missing_skills: { name: string }[] }[];
    assert.ok(json[0]?.missing_skills.some((m) => m.name === 'risky'));
  });

  it('one a person allowed stays when another install runs', () => {
    assert.deepEqual(install(['risky']).installed.map((s) => s.name), ['good', 'risky', 'shut']);
    fs.rmSync(path.join(repo, '.claude', 'skills', 'good'), { recursive: true });
    assert.deepEqual(install().installed.map((s) => s.name), ['good', 'risky', 'shut']);
    assert.ok(!('risky' in reasons()));
  });

  it('a new version is looked at again, and a copy the scan stops there keeps the old one in place', () => {
    writeFiles(org(), { 'capabilities.yaml': catalog(NEXT) });
    assert.equal(item().status, 'update');
    writeFiles(repo, { '.claude/skills/risky/SKILL.md': skill('risky', 'The version from before.') });
    const r = install();
    assert.deepEqual(r.flagged.map((f) => f.name), ['risky']);
    assert.ok(r.installed.some((s) => s.name === 'risky' && s.commit === REF), 'still on record, at its own version');
    assert.match(fs.readFileSync(path.join(repo, '.claude', 'skills', 'risky', 'SKILL.md'), 'utf8'), /from before/);
  });

  it('a refusal is remembered for this project: not offered, not used, and it can be taken back', () => {
    setSkillDeclined(ctx(), ['absent', 'good'], true);
    assert.deepEqual(ctx().project.skills_declined, ['absent', 'good']);
    assert.ok(!installPlan(ctx().project, ctx().company, ctx().home).some((i) => i.names.includes('absent') || i.names.includes('good')));
    assert.equal(reasons().absent, 'declined');
    assert.ok(!told().includes('good'));
    assert.throws(() => setSkillDeclined(ctx(), ['no-such-skill'], true), /no-such-skill/);
    setSkillDeclined(ctx(), ['absent', 'good'], false);
    assert.equal(ctx().project.skills_declined, undefined);
    assert.ok(told().includes('good'));
  });

  it('only a person refuses a skill', () => {
    assert.ok(checkCommand('deir skills decline good'));
    const agent = deir(sb, ['skills', 'decline', 'good'], { cwd: repo, env: { CLAUDECODE: '1' } });
    assert.equal(agent.status, 64);
    assert.equal(deir(sb, ['skills', 'decline', 'good'], { cwd: repo }).status, 0);
    assert.deepEqual(ctx().project.skills_declined, ['good']);
    assert.equal(deir(sb, ['skills', 'decline', '--undo', 'good'], { cwd: repo }).status, 0);
    assert.equal(ctx().project.skills_declined, undefined);
  });
});

describe('what could not be decided or placed', () => {
  it('is said in deir skills status', () => {
    const sb = sandbox();
    try {
      const repo = initProject(sb, 'odd', [], { staffed: true });
      writeFiles(repo, { '.claude/skills/zebra-notes/SKILL.md': skill('zebra-notes'), '.claude/skills/our-conventions/SKILL.md': skill('our-conventions'), '.claude/skills/team-conventions/SKILL.md': skill('team-conventions') });
      assert.equal(deir(sb, ['sync'], { cwd: repo }).status, 0);
      const { stdout } = deir(sb, ['skills', 'status'], { cwd: repo });
      assert.match(stdout, /no area for: zebra-notes/);
      assert.match(stdout, /equally important.*our-conventions, team-conventions/);
      assert.match(stdout, /agent_skills/);
    } finally {
      sb.cleanup();
    }
  });
});
