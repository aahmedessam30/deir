// What a source installs: only the skills that are named, never a test fixture or another skill of the same repo,
// and why each missing one is missing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { agentSkills, installPlan, installSkills, loadContext, preloadSource, type Fetcher, type InstallResult } from '@deir/core';
import { initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const skill = (name: string, more = '', body = `Use ${name}.`) => `---\nname: ${name}\ndescription: ${name} skill.\n${more}---\n${body}\n`;
const COMMIT = 'c0ffee0000000000000000000000000000000004';
const bind = (area: string, value: string) => `  ${area}:\n    pin: { skill: "${value}", source: https://github.com/example/${area} }\n`;

const SOURCES: Record<string, Record<string, string>> = {
  'example/qa-e2e': { '.claude/skills/dev/SKILL.md': skill('dev'), 'skills/browser-cli/SKILL.md': skill('browser-cli') },
  'example/tdd': { 'SKILL.md': skill('phone-tests'), 'notes.md': 'x\n' },
  'example/docs': { 'skills/one/SKILL.md': skill('one'), 'skills/two/SKILL.md': skill('two') },
  'example/devops': { 'tests/Fixtures/skills/ship/SKILL.md': skill('ship', '', 'A fixture.'), 'src/2/ship/SKILL.blade.php': 'x\n' },
  'example/research': { 'plugins/a/b/dig/SKILL.md': skill('dig', '', 'The copy.'), 'skills/dig/SKILL.md': skill('dig', '', 'The skill.') },
};
const fetch: Fetcher = (url, _ref, dest) => {
  fs.mkdirSync(dest, { recursive: true });
  writeFiles(dest, SOURCES[Object.keys(SOURCES).find((k) => url.includes(k)) ?? ''] ?? {});
  return COMMIT;
};

describe('a source installs the skills that are named', () => {
  let sb: Sandbox;
  let repo: string;
  let results: InstallResult[];
  const of = (area: string) => results.find((r) => r.item.capabilities.includes(area))!;
  const there = (n: string) => fs.existsSync(path.join(repo, '.claude', 'skills', n, 'SKILL.md'));
  before(() => {
    sb = sandbox();
    writeFiles(path.join(sb.deirHome, 'companies', 'northwind'), {
      'capabilities.yaml': `capabilities:\n${bind('qa-e2e', 'browser-cli')}${bind('tdd', 'phone-tests')}${bind('docs', 'our-docs')}${bind('devops', 'kit:ship')}${bind('research', 'kit:dig')}`,
    });
    repo = initProject(sb, 'sources');
    const ctx = loadContext(repo);
    const only = installPlan(ctx.project, ctx.company, ctx.home).filter((i) => i.source.includes('/example/')).map((i) => i.id);
    results = installSkills(ctx.project, ctx.company, ctx.home, { fetch, only });
  });
  after(() => sb.cleanup());

  it('a source named after its skill brings that skill only', () => {
    assert.deepEqual(of('qa-e2e').installed.map((s) => s.name), ['browser-cli']);
    assert.ok(there('browser-cli') && !there('dev'));
  });

  it('a skill at the top of its repo keeps its own name', () => {
    assert.deepEqual(of('tdd').installed.map((s) => s.name), ['phone-tests']);
    assert.ok(!there(COMMIT));
  });

  it('several skills and none of that name: nothing is installed, and it says which there are', () => {
    assert.equal(of('docs').status, 'not-found');
    assert.match(of('docs').message ?? '', /has 2 skills: one, two/);
    assert.ok(!there('one') && !there('two'));
  });

  it('a test fixture of the source is never the skill', () => {
    assert.equal(of('devops').installed.length, 0);
    assert.match(of('devops').message ?? '', /template/);
  });

  it('of two copies in one source, the one nearest the top', () => {
    assert.match(fs.readFileSync(path.join(repo, '.claude', 'skills', 'dig', 'SKILL.md'), 'utf8'), /The skill\./);
  });

  it('an extra skill an older version brought is no longer given to an agent', () => {
    const file = path.join(repo, '.deir', 'skills.lock.json');
    const lock = JSON.parse(fs.readFileSync(file, 'utf8')) as { installed: Record<string, { skills: { name: string; path: string }[] }> };
    const rec = Object.values(lock.installed).find((r) => r.skills.some((s) => s.name === 'browser-cli'))!;
    rec.skills.unshift({ ...rec.skills[0]!, name: 'dev', path: '.claude/skills/dev' });
    fs.writeFileSync(file, JSON.stringify(lock));
    writeFiles(repo, { '.claude/skills/dev/SKILL.md': skill('dev') });
    const ctx = loadContext(repo);
    const qa = ctx.company.departments.flatMap((d) => d.agents).find((a) => a.role === 'qa-tester')!;
    const got = agentSkills(qa, preloadSource(ctx));
    assert.deepEqual([...got.start, ...got.on_call].map((s) => s.name), ['browser-cli']);
  });
});

describe('the product manager', () => {
  it('starts with skills an agent can load', () => {
    const sb = sandbox();
    try {
      const ctx = loadContext(initProject(sb, 'pm'));
      const pm = ctx.company.departments.flatMap((d) => d.agents).find((a) => a.role === 'product-manager')!;
      assert.deepEqual(agentSkills(pm, preloadSource(ctx), { pending: true }).start.map((s) => s.name), ['grilling', 'write-spec']);
      const names = installPlan(ctx.project, ctx.company, ctx.home).flatMap((i) => i.names);
      for (const closed of ['grill-me', 'to-spec', 'to-tickets']) assert.ok(!names.includes(closed), closed);
    } finally {
      sb.cleanup();
    }
  });
});
