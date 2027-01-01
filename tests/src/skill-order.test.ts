// The order of skills (skill-order.yaml): which area a project's own skill belongs to, by whole words of its
// name; which skills are the project's conventions and whom they concern; and what is reported, never guessed.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { classifyRepoSkill, loadContext, loadSkillOrder, nameWords, conventionsFor, scanRepo, unplacedSkills } from '@deir/core';
import { initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const SKILL = (name: string, body = `${name} rules.`) => `---\nname: ${name}\ndescription: ${body}\n---\n${body}\n`;
const areas = (name: string) => classifyRepoSkill(name).areas;

describe('a skill name is matched by whole words', () => {
  it('never by a part of a word', () => {
    assert.deepEqual(areas('axios-client'), [], 'axios is not ios');
    assert.deepEqual(areas('nextcloud-sync'), []);
    assert.deepEqual(areas('quadrant-charts'), [], 'quadrant is not adr');
    assert.deepEqual(areas('ios-widgets'), ['mobile-build']);
    assert.deepEqual(areas('laravel-actions'), ['backend-build']);
  });

  it('splits dashes, underscores, camel case and version numbers', () => {
    assert.deepEqual(nameWords('LaravelActions_v2.api'), ['laravel', 'actions', 'v', 'api']);
    assert.deepEqual(nameWords('e2e-a11y-i18n'), ['e2e', 'a11y', 'i18n']);
    assert.deepEqual(areas('vue3-forms'), ['frontend-build']);
  });

  it('a longer phrase claims its words, and one name can serve two areas', () => {
    assert.deepEqual(areas('react-native-lists'), ['mobile-build'], 'not frontend by its word react');
    assert.deepEqual(areas('react-forms'), ['frontend-build']);
    assert.deepEqual([...areas('laravel-testing')].sort(), ['backend-build', 'tdd']);
    assert.deepEqual(areas('speckit-specify'), ['spec-writing']);
  });
});

describe('the order file', () => {
  it('gives every built-in role one essential skill, which is among its start skills', () => {
    const order = loadSkillOrder('software-company');
    const sb = sandbox();
    try {
      const repo = initProject(sb, 'roles');
      for (const a of loadContext(repo).company.departments.flatMap((d) => d.agents)) {
        const r = order.roles[a.role];
        assert.ok(r, `${a.role} is not in skill-order.yaml`);
        assert.ok(r.essential, `${a.role} has no essential skill`);
        assert.ok(r.start.some((s) => s.skill === r.essential || s.area), `${a.role}: ${r.essential} is not a start skill`);
      }
    } finally {
      sb.cleanup();
    }
  });
});

describe("a project's conventions and the skills Deir cannot place", () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'conventions');
    writeFiles(repo, Object.fromEntries(['project-conventions', 'frontend-conventions', 'invoice-export', 'issue'].map((n) => [`.claude/skills/${n}/SKILL.md`, SKILL(n)])));
  });
  after(() => sb.cleanup());

  it('general ones reach every role but marketing; one that names an area reaches the roles of that area', () => {
    const scan = scanRepo(repo);
    const by = Object.fromEntries(loadContext(repo).company.departments.flatMap((d) => d.agents).map((a) => [a.role, conventionsFor(a, scan)]));
    for (const role of ['ui-designer', 'design-critic', 'architect', 'backend-builder', 'security-reviewer']) assert.deepEqual(by[role], ['project-conventions'], role);
    assert.deepEqual(by['frontend-builder'], ['frontend-conventions', 'project-conventions'], 'the one of its own area first');
    assert.deepEqual(by.marketer, []);
  });

  it('a skill that matches nothing is not called a convention: it is reported', () => {
    const scan = scanRepo(repo);
    assert.deepEqual(unplacedSkills(scan), ['invoice-export'], 'a flow such as issue has its place');
  });
});
