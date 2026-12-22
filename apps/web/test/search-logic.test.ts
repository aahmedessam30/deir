// The header search's logic: where a result leads and what its second line says, the arrow keys, and which
// key presses open the search.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { flatHits, hitPath, hitSubtitle, isTypingTarget, moveActive, opensSearch, optionId, type SearchHit } from '../src/components/search/search-logic.js';

const project: SearchHit = { kind: 'project', id: 'willow-studio', name: 'Willow Studio', org: 'northwind', org_name: 'Northwind', project: 'willow-studio', project_name: 'Willow Studio' };
const standalone: SearchHit = { ...project, org: null, org_name: null };
const feature: SearchHit = { kind: 'feature', id: 'contact-form', name: 'Contact form', org: 'northwind', org_name: 'Northwind', project: 'willow-studio', project_name: 'Willow Studio', feature: 'contact-form' };
const agent: SearchHit = { kind: 'agent', id: 'backend-builder', name: 'Ptah', org: 'northwind', org_name: 'Northwind', department: 'Engineering' };
const org: SearchHit = { kind: 'org', id: 'northwind', name: 'Northwind', org: 'northwind', org_name: 'Northwind' };

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });

describe('search results', () => {
  it('lead straight to their page', () => {
    assert.equal(hitPath(org), '/orgs/northwind');
    assert.equal(hitPath(project), '/orgs/northwind/projects/willow-studio');
    assert.equal(hitPath(standalone), '/projects/willow-studio');
    assert.equal(hitPath(feature), '/orgs/northwind/projects/willow-studio/features/contact-form');
    assert.equal(hitPath(agent), '/orgs/northwind');
  });

  it('say where they live', () => {
    assert.equal(hitSubtitle(project, 'Standalone'), 'Northwind');
    assert.equal(hitSubtitle(standalone, 'مستقل'), 'مستقل');
    assert.equal(hitSubtitle(feature, 'Standalone'), 'Northwind / Willow Studio');
    assert.equal(hitSubtitle(agent, 'Standalone'), 'Northwind / Engineering');
  });

  it('give each option a distinct, id-safe element id', () => {
    const ids = [org, project, standalone, feature, agent].map((h) => optionId('s1', h));
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]+$/);
  });

  it('are walked in group order', () => {
    const hits = flatHits([
      { kind: 'org', total: 1, items: [org] },
      { kind: 'project', total: 9, items: [project, standalone] },
    ]);
    assert.deepEqual(hits, [org, project, standalone]);
  });
});

describe('the arrow keys', () => {
  it('move down and up and wrap around', () => {
    assert.equal(moveActive(-1, 'ArrowDown', 3), 0);
    assert.equal(moveActive(0, 'ArrowDown', 3), 1);
    assert.equal(moveActive(2, 'ArrowDown', 3), 0);
    assert.equal(moveActive(0, 'ArrowUp', 3), 2);
    assert.equal(moveActive(-1, 'ArrowUp', 3), 2);
    assert.equal(moveActive(1, 'End', 3), 2);
    assert.equal(moveActive(2, 'Home', 3), 0);
  });

  it('choose nothing when there are no results', () => {
    assert.equal(moveActive(0, 'ArrowDown', 0), -1);
  });
});

describe('opening the search', () => {
  it('takes Ctrl+K and Cmd+K anywhere, even in a field', () => {
    const field = { tagName: 'INPUT', type: 'text' };
    assert.equal(opensSearch(key('k', { ctrlKey: true }), field), true);
    assert.equal(opensSearch(key('K', { metaKey: true }), null), true);
    assert.equal(opensSearch(key('k', { ctrlKey: true, altKey: true }), null), false);
    assert.equal(opensSearch(key('k'), null), false);
  });

  it('takes "/" only outside a field', () => {
    assert.equal(opensSearch(key('/'), { tagName: 'BODY' }), true);
    assert.equal(opensSearch(key('/'), { tagName: 'BUTTON' }), true);
    assert.equal(opensSearch(key('/'), { tagName: 'INPUT', type: 'checkbox' }), true);
    assert.equal(opensSearch(key('/'), { tagName: 'INPUT', type: 'search' }), false);
    assert.equal(opensSearch(key('/'), { tagName: 'TEXTAREA' }), false);
    assert.equal(opensSearch(key('/'), { tagName: 'DIV', isContentEditable: true }), false);
  });

  it('knows which elements take typing', () => {
    assert.equal(isTypingTarget({ tagName: 'input' }), true);
    assert.equal(isTypingTarget({ tagName: 'SELECT' }), true);
    assert.equal(isTypingTarget({ tagName: 'A' }), false);
    assert.equal(isTypingTarget(null), false);
  });
});
