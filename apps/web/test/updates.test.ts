// The Updates page's lists: search, organization and grouping, and the sources a skill install would use.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canPick, groupUpdates, skillSources, type MissingSkill, type ProjectUpdate } from '../src/lib/updates.js';

const skill = (source: string, name: string, ref = 'abc1234'): MissingSkill => ({ id: `${source}#${name}`, names: [name], source, ref, update: false });
const project = (org: string | null, id: string, over: Partial<ProjectUpdate> = {}): ProjectUpdate => ({
  org, org_name: org && org[0]!.toUpperCase() + org.slice(1), id, name: id, files: [], agents: { added: [], updated: [], removed: [] }, skills: [], skills_held: 0, error: null, open_sessions: 0, can_update: true, can_install: true, ...over,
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
  });

  it('counts each download source once, with its skills and projects', () => {
    assert.deepEqual(skillSources(projects), [
      { source: 'acme/skills', refs: ['abc1234'], skills: ['review', 'tests'], projects: 2 },
      { source: 'other/pack', refs: ['abc1234'], skills: ['docs'], projects: 1 },
    ]);
  });
});
