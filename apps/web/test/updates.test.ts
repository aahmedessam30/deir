// The Updates page's lists: search, organization and grouping, and the sources a skill install would use.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canPick, groupUpdates, isBehind, needsLook, skillSources, type MissingSkill, type ProjectUpdate } from '../src/lib/updates.js';

const skill = (source: string, name: string, ref = 'abc1234'): MissingSkill => ({ id: `${source}#${name}`, names: [name], source, ref, update: false });
const project = (org: string | null, id: string, over: Partial<ProjectUpdate> = {}): ProjectUpdate => ({
  org, org_name: org && org[0]!.toUpperCase() + org.slice(1), id, name: id, files: [], files_after: [], agents: { added: [], updated: [], removed: [] }, skills: [], skills_held: 0, missing: [], extra: [], catalog_only: [], error: null, open_sessions: 0, can_update: true, can_install: true, ...over,
});
const old = { files: [{ path: '.claude/agents/ptah.md', kind: 'update' as const }] };
const projects = [
  project(null, 'notes', old),
  project('willow', 'site'),
  project('willow', 'shop', { skills: [skill('acme/skills', 'review'), skill('acme/skills', 'tests')] }),
  project('northwind', 'api', { ...old, skills: [skill('acme/skills', 'review'), skill('other/pack', 'docs')] }),
];
const shape = (opts?: Parameters<typeof groupUpdates>[1]) => groupUpdates(projects, opts).map((g) => `${g.name || '-'}: ${g.projects.map((p) => p.id).join(' ')}`);

describe('the Updates page', () => {
  it('groups by organization, the projects behind first and standalone ones last, and narrows by search and organization', () => {
    for (const [opts, want] of [
      [undefined, ['Northwind: api', 'Willow: shop site', '-: notes']],
      [{ behindOnly: true }, ['Northwind: api', 'Willow: shop', '-: notes']],
      [{ org: 'willow' }, ['Willow: shop site']],
      [{ q: ' WILLOW ' }, ['Willow: shop site']],
      [{ q: 'api', org: 'willow' }, []],
    ] as const) assert.deepEqual(shape(opts), want, JSON.stringify(opts));
  });

  it('offers a project only for what this person may do there', () => {
    assert.ok(canPick(project('a', 'x', old)));
    assert.ok(!canPick(project('a', 'x', { ...old, can_update: false })));
    assert.ok(!canPick(project('a', 'x')));
    const leftover = { extra: [{ name: 'old', why: 'not-asked' as const }] };
    assert.ok(canPick(project('a', 'x', leftover)));
    assert.ok(!canPick(project('a', 'x', { ...leftover, can_install: false })), 'removing skills is for who may install them');
  });

  it('shows a project set to one side of the skills, though nothing is behind there', () => {
    const p = project('a', 'x', { catalog_only: ['qa-e2e'] });
    assert.deepEqual([needsLook(p), isBehind(p), canPick(p)], [true, false, false]);
    assert.ok(!needsLook(project('a', 'x')));
  });

  it('counts each download source once, with its skills and projects', () => {
    assert.deepEqual(skillSources(projects), [
      { source: 'acme/skills', refs: ['abc1234'], skills: ['review', 'tests'], projects: 2 },
      { source: 'other/pack', refs: ['abc1234'], skills: ['docs'], projects: 1 },
    ]);
  });
});
