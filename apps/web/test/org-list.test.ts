// The lists of organizations: what counts as opening one, the ones opened last first, and the search.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { matchOrgs, orgOfPage, recentFirst, recentOrgs, rememberOrg } from '../src/lib/org-list.js';

const orgs = ['Maple', 'Cedar', 'Northwind', 'Aspen', 'Birch', 'Oak', 'Willow'].map((name) => ({ id: name.toLowerCase(), name, git_owner: name === 'Oak' ? 'sam-carter' : null }));
const ids = (list: { id: string }[]) => list.map((o) => o.id);

describe('lists of organizations', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  });

  it('knows which organization a page is about', () => {
    for (const [path, search, want] of [
      ['/orgs/oak', '', 'oak'],
      ['/orgs/oak/projects/site', '', 'oak'],
      ['/team', '?org=oak', 'oak'],
      ['/members', '?org=oak', 'oak'],
      ['/orgs/new', '', null],
      ['/team', '', null],
      ['/projects/new', '?org=oak', null],
    ] as const) assert.equal(orgOfPage(path, search), want, path + search);
  });

  it('puts the ones opened last first, at most five, without repeating or inventing any', () => {
    for (const id of ['cedar', 'gone', 'oak', 'maple', 'birch', 'willow', 'aspen', 'oak']) rememberOrg(id);
    assert.deepEqual(recentOrgs(), ['oak', 'aspen', 'willow', 'birch', 'maple', 'gone', 'cedar']);
    const { recent, rest } = recentFirst(orgs, recentOrgs());
    assert.deepEqual(ids(recent), ['oak', 'aspen', 'willow', 'birch', 'maple']);
    assert.deepEqual(ids(rest), ['cedar', 'northwind']);
  });

  it('finds by name, id or git owner, any case', () => {
    assert.deepEqual(ids(matchOrgs(orgs, ' W')), ['northwind', 'willow']);
    assert.deepEqual(ids(matchOrgs(orgs, 'sam-c')), ['oak']);
    assert.deepEqual(ids(matchOrgs(orgs, 'zzz')), []);
  });
});
