// What an agent starts with and what it has on call: the project's skills beside Deir's. At most three from the
// start: a person's choice, the project's conventions, the project's skills for the agent's areas, then the
// role's list in skill-order.yaml, whose essential skill always keeps a place.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { addCustomAgent, agentSkills, installPlan, installSkills, loadContext, loadProject, preloadSource, refreshRepoSkills, saveProject, type AgentSkills, type Fetcher } from '@deir/core';
import { deir, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const skill = (name: string, more = '') => `---\nname: ${name}\ndescription: Use for ${name}. More words.\n${more}---\nUse ${name}.\n`;
const folder = (names: string[]) => Object.fromEntries(names.map((n) => [`skills/${n}/SKILL.md`, skill(n)]));
const SOURCES: Record<string, Record<string, string>> = {
  'pbakaus/impeccable': { '.claude/skills/impeccable/SKILL.md': skill('impeccable'), LICENSE: 'Apache License 2.0\n' },
  'nextlevelbuilder/ui-ux-pro-max-skill': folder(['ui-ux-pro-max']),
  'anthropics/skills': folder(['frontend-design', 'webapp-testing', 'doc-coauthoring']),
  'knowledge-work-plugins': folder(['design-critique', 'accessibility-review', 'ux-copy', 'write-spec', 'sprint-planning', 'memory-management']),
  'halimabobaker/arabic-rtl-skill': folder(['arabic-rtl']),
  'obra/superpowers': folder(['test-driven-development', 'systematic-debugging']),
  'laravel/boost': folder(['laravel-best-practices']),
  'planetscale/database-skills': folder(['mysql']),
  'DietrichGebert/ponytail': folder(['ponytail', 'ponytail-review']),
  'trailofbits/skills': folder(['differential-review', 'supply-chain-risk-auditor']),
  'OWASP/secure-agent-playbook': folder(['code-review-security']),
  'claude-plugins-official': folder(['claude-security']),
};
const fetch: Fetcher = (url, _ref, dest) => {
  fs.mkdirSync(dest, { recursive: true });
  writeFiles(dest, SOURCES[Object.keys(SOURCES).find((k) => url.includes(k)) ?? ''] ?? {});
  return 'c0ffee0000000000000000000000000000000003';
};

describe('what an agent starts with', () => {
  let sb: Sandbox;
  let repo: string;
  let config: string;
  const own = (...names: string[]) => {
    writeFiles(repo, Object.fromEntries(names.map((n) => [`.claude/skills/${n}/SKILL.md`, skill(n)])));
    refreshRepoSkills(repo);
  };
  const skills = (role: string, pending = false): AgentSkills => {
    const ctx = loadContext(repo);
    return agentSkills(ctx.company.departments.flatMap((d) => d.agents).find((a) => a.role === role)!, preloadSource(ctx), { pending });
  };
  const start = (role: string) => skills(role).start.map((s) => s.name);
  const onCall = (role: string) => skills(role).on_call.map((s) => s.name);
  const set = (change: Record<string, unknown>) => saveProject({ ...loadProject(repo), ...change });
  const catalog = new Set<string>();
  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'start-skills');
    const ctx = loadContext(repo);
    installSkills(ctx.project, ctx.company, ctx.home, { fetch });
    for (const n of fs.readdirSync(path.join(repo, '.claude', 'skills'))) catalog.add(n);
    config = fs.readFileSync(path.join(repo, '.deir', 'project.yaml'), 'utf8');
  });
  afterEach(() => {
    for (const n of fs.readdirSync(path.join(repo, '.claude', 'skills'))) if (!catalog.has(n)) fs.rmSync(path.join(repo, '.claude', 'skills', n), { recursive: true });
    fs.writeFileSync(path.join(repo, '.deir', 'project.yaml'), config);
    refreshRepoSkills(repo);
  });
  after(() => sb.cleanup());

  it("with no skill of its own: the role's list, for the project's stack", () => {
    assert.deepEqual(start('backend-builder'), ['laravel-best-practices', 'test-driven-development', 'ponytail']);
    assert.deepEqual(start('ui-designer'), ['impeccable', 'design-look']);
    assert.deepEqual(start('security-reviewer'), ['differential-review', 'code-review-security'], 'the whole-project audit is on call');
    assert.ok(onCall('security-reviewer').includes('claude-security'));
    assert.ok(onCall('backend-builder').includes('mysql'));
  });

  it("one narrow skill of the project comes first and cancels nothing", () => {
    own('laravel-actions');
    assert.deepEqual(start('backend-builder'), ['laravel-actions', 'laravel-best-practices', 'test-driven-development']);
    assert.ok(onCall('backend-builder').includes('ponytail'));
  });

  it("the essential skill keeps its place; the designer starts with the project's conventions, impeccable and design-look", () => {
    own('project-conventions', 'laravel-architecture', 'laravel-module-layout', 'laravel-api-shape');
    assert.deepEqual(start('backend-builder'), ['project-conventions', 'laravel-architecture', 'test-driven-development']);
    assert.deepEqual(start('ui-designer'), ['project-conventions', 'impeccable', 'design-look']);
    assert.equal(start('design-critic')[0], 'project-conventions');
    set({ languages: { ui: ['ar'] } });
    assert.deepEqual(start('ui-designer'), ['project-conventions', 'impeccable', 'design-look']);
    assert.match(skills('ui-designer').on_call.find((s) => s.name === 'arabic-rtl')?.when ?? '', /Arabic, Urdu or another right-to-left language/);
  });

  it("an Arabic page: the designer must open the Arabic skill first, the project's own before Deir's, and the critic sends it back otherwise", () => {
    own('project-conventions', 'shop-arabic');
    set({ languages: { ui: ['ur'] } });
    const told = onCall('ui-designer');
    assert.ok(told.includes('shop-arabic') || start('ui-designer').includes('shop-arabic'));
    assert.ok(told.includes('arabic-rtl'));
    assert.equal(deir(sb, ['sync'], { cwd: repo }).status, 0);
    const card = (role: string) => fs.readFileSync(path.join(repo, '.claude', 'agents', `${role}.md`), 'utf8');
    const designer = card('khepri');
    const step = designer.indexOf('## Before you draw a page in Arabic or Urdu');
    assert.ok(step > 0 && step < designer.indexOf('## Look at good work before you draw'));
    assert.match(designer, /project's own Arabic or RTL skill first/);
    for (const c of [designer, card('bastet')]) assert.match(c, /Arabic skill opened:/);
    assert.match(card('bastet'), /reject the design whatever its look/);
  });

  it('two equal skills for one place: neither starts, both are on call, and the tie is reported', () => {
    own('project-conventions', 'laravel-actions', 'laravel-queues');
    const s = skills('backend-builder');
    assert.deepEqual(s.start.map((x) => x.name), ['project-conventions', 'laravel-best-practices', 'test-driven-development']);
    assert.deepEqual(s.undecided, ['laravel-actions', 'laravel-queues']);
    assert.ok(s.on_call.some((x) => x.name === 'laravel-queues' && x.when === 'Use for laravel-queues.'));
  });

  it("a person's choice comes first, and only it can leave the essential skill out; the project's choice over the organization's", () => {
    own('laravel-actions', 'invoice-export');
    const org = path.join(sb.deirHome, 'companies', 'northwind', 'company.yaml');
    const before = fs.readFileSync(org, 'utf8');
    fs.writeFileSync(org, `${before}\nagent_skills: { backend-builder: [mysql] }\n`);
    assert.deepEqual(start('backend-builder'), ['mysql', 'laravel-actions', 'laravel-best-practices']);
    set({ agent_skills: { 'backend-builder': ['invoice-export', 'ponytail'] } });
    assert.deepEqual(start('backend-builder'), ['invoice-export', 'ponytail', 'laravel-actions']);
    fs.writeFileSync(org, before);
  });

  it('same name: only the project’s own', () => {
    own('impeccable-notes');
    const mine = path.join(repo, '.claude', 'skills', 'design-critique');
    writeFiles(repo, { '.agents/skills/design-critique/SKILL.md': skill('design-critique') });
    refreshRepoSkills(repo);
    assert.ok(fs.existsSync(mine));
    const all = [...skills('design-critic', true).start, ...skills('design-critic', true).on_call].filter((s) => s.name === 'design-critique');
    assert.equal(all.length, 1);
    assert.equal(all[0]?.source, undefined, "the project's");
    fs.rmSync(path.join(repo, '.agents', 'skills', 'design-critique'), { recursive: true });
  });

  it('per area: the project only, Deir only, or both; an area with skills of its own is offered only the essential ones', () => {
    own('laravel-actions', 'pest-testing');
    const planned = () => {
      const ctx = loadContext(repo);
      return installPlan(ctx.project, ctx.company, ctx.home).flatMap((i) => i.names);
    };
    assert.ok(planned().includes('test-driven-development'), 'essential for the builders');
    assert.ok(!planned().includes('laravel-best-practices'), 'not offered beside the project’s own');
    set({ skill_sources: { 'backend-build': 'repo' } });
    assert.deepEqual(start('backend-builder').filter((n) => n === 'laravel-best-practices'), []);
    set({ skill_sources: { 'backend-build': 'catalog' } });
    assert.ok(!start('backend-builder').includes('laravel-actions'));
    assert.ok(planned().includes('laravel-best-practices'));
    set({ skill_sources: { 'backend-build': 'both' } });
    assert.equal(start('backend-builder')[0], 'laravel-actions');
  });

  it("Spec Kit's own spec skill comes before Deir's for the product manager", () => {
    own('speckit-specify');
    assert.deepEqual(start('product-manager').slice(0, 1), ['speckit-specify']);
    assert.ok(start('product-manager').includes('write-spec'));
  });

  it('a skill closed to agents never starts, nor is it on call', () => {
    writeFiles(repo, { '.claude/skills/laravel-release/SKILL.md': skill('laravel-release', 'disable-model-invocation: true\n') });
    refreshRepoSkills(repo);
    assert.ok(!start('backend-builder').includes('laravel-release'));
    assert.ok(!onCall('backend-builder').includes('laravel-release'));
  });

  it('an agent a person added: one skill per area in the order of its file, or the ones the file names', () => {
    const file = (more: string) => `---\nrole: release-helper\nname: Willow\ndescription: Helps with releases.\ndepartment: product\ncapabilities: [docs, spec-writing]\n${more}---\nHelp.\n`;
    addCustomAgent('northwind', file(''), sb.deirHome);
    set({ agents: undefined });
    assert.deepEqual(start('release-helper'), ['doc-coauthoring', 'write-spec', 'sprint-planning']);
    addCustomAgent('northwind', file('start_skills: [write-spec]\n'), sb.deirHome, { replace: true });
    assert.equal(start('release-helper')[0], 'write-spec');
  });

  it('the agent file names what is there, says when to read the rest, and never an uninstalled skill', () => {
    own('laravel-actions', 'invoice-export');
    assert.equal(deir(sb, ['sync'], { cwd: repo }).status, 0);
    const text = fs.readFileSync(path.join(repo, '.claude', 'agents', 'ptah.md'), 'utf8');
    assert.match(text, /^skills:\n {2}- laravel-actions\n {2}- laravel-best-practices\n {2}- test-driven-development$/m);
    assert.match(text, /- invoice-export: Use for invoice-export\./);
    assert.doesNotMatch(text, /infer-conventions/, 'in the catalog, not installed');
    assert.match(fs.readFileSync(path.join(repo, '.claude', 'agents', 'sekhmet.md'), 'utf8'), /- claude-security: .*whole project/);
  });
});
