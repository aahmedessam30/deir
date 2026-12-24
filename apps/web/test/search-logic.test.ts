// The header search's logic: where a result leads and what its second line says, the arrow keys, and which
// key presses open the search.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstHit, hitPath, hitSubtitle, hitTitle, isTypingTarget, moveActive, opensSearch, optionId, rowId, searchRows, type SearchGroup, type SearchHit } from '../src/components/search/search-logic.js';

const project: SearchHit = { kind: 'project', id: 'willow-studio', name: 'Willow Studio', org: 'northwind', org_name: 'Northwind', project: 'willow-studio', project_name: 'Willow Studio' };
const standalone: SearchHit = { ...project, org: null, org_name: null };
const feature: SearchHit = { kind: 'feature', id: 'contact-form', name: 'Contact form', org: 'northwind', org_name: 'Northwind', project: 'willow-studio', project_name: 'Willow Studio', feature: 'contact-form' };
const agent: SearchHit = { kind: 'agent', id: 'backend-builder', name: 'Ptah', org: 'northwind', org_name: 'Northwind', department: 'Engineering' };
const agentHere: SearchHit = { ...agent, office_project: 'willow-studio' };
const started = new Date(2026, 11, 22, 9, 5).toISOString();
const session: SearchHit = { kind: 'session', id: 's-invoice', name: 'Invoice cleanup', named: true, org: 'northwind', org_name: 'Northwind', project: 'willow-studio', project_name: 'Willow Studio', started_at: started, status: 'working' };
const unnamed: SearchHit = { ...session, id: 's-plain', name: 'Willow Studio', named: false, status: 'idle' };
const org: SearchHit = { kind: 'org', id: 'northwind', name: 'Northwind', org: 'northwind', org_name: 'Northwind' };

const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });

describe('search results', () => {
  it('lead straight to their page', () => {
    assert.equal(hitPath(org), '/orgs/northwind');
    assert.equal(hitPath(project), '/orgs/northwind/projects/willow-studio');
    assert.equal(hitPath(standalone), '/projects/willow-studio');
    assert.equal(hitPath(feature), '/orgs/northwind/projects/willow-studio/features/contact-form');
    assert.equal(hitPath(session), '/office?org=northwind&project=willow-studio&session=s-invoice');
    assert.equal(hitPath({ ...session, org: null, org_name: null }), '/office?project=willow-studio&session=s-invoice');
    assert.equal(hitPath(agentHere), '/office?org=northwind&project=willow-studio&agent=backend-builder');
    assert.equal(hitPath(agent), '/office?agent=backend-builder');
  });

  it('name a session by its title, or its project and start time when it has none', () => {
    assert.equal(hitTitle(session, 'en'), 'Invoice cleanup');
    assert.equal(hitTitle(unnamed, 'en'), 'Willow Studio · 09:05');
    assert.equal(hitTitle({ ...unnamed, started_at: 'bad' }, 'en'), 'Willow Studio');
    assert.equal(hitTitle(project, 'en'), 'Willow Studio');
  });

  it('say where they live', () => {
    assert.equal(hitSubtitle(project, 'Standalone'), 'Northwind');
    assert.equal(hitSubtitle(standalone, 'مستقل'), 'مستقل');
    assert.equal(hitSubtitle(feature, 'Standalone'), 'Northwind / Willow Studio');
    assert.equal(hitSubtitle(agent, 'Standalone'), 'Northwind / Engineering');
    assert.equal(hitSubtitle(session, 'Standalone', (s) => (s === 'working' ? 'يعمل' : 'متاح')), 'Willow Studio / يعمل');
    assert.equal(hitSubtitle(unnamed, 'Standalone'), 'Willow Studio / idle');
  });

  it('give each option a distinct, id-safe element id', () => {
    const ids = [org, project, standalone, feature, session, unnamed, agent].map((h) => optionId('s1', h));
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]+$/);
  });

  it('are walked in group order, with the way to a longer list after its group and the way back first', () => {
    const groups: SearchGroup[] = [
      { kind: 'org', total: 1, items: [org] },
      { kind: 'project', total: 9, items: [project, standalone] },
    ];
    const walk = (only: 'project' | null, shown = groups) => searchRows(shown, only).map((r) => (r.type === 'hit' ? r.hit.name : r.type));
    assert.deepEqual(walk(null), ['Northwind', 'Willow Studio', 'Willow Studio', 'all']);
    // The whole list of one kind, even when it is cut at the server's limit, has only the way back.
    const all = searchRows(groups.slice(1), 'project');
    assert.deepEqual(walk('project', groups.slice(1)), ['back', 'Willow Studio', 'Willow Studio']);
    assert.equal(firstHit(all), 1, 'Enter opens the best result, not the way back');
    assert.equal(firstHit([]), -1);
    const ids = [...searchRows(groups, null), { type: 'back' as const }].map((r) => rowId('s1', r));
    assert.equal(new Set(ids).size, ids.length);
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
