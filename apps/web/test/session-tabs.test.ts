// The session tabs over the floor (src/components/sessions/tab-fit.ts): the order, how many fit on one row,
// the selected session always on the row, the "+N more" search, and each session's name.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterTabs, fitCount, orderTabs, splitTabs } from '../src/components/sessions/tab-fit.js';
import { sessionName, shortSessionName, withFallbackSuffixes } from '../src/lib/session-name.js';

const card = (id: string, status = 'idle', live = false) => ({ id, status, live });

describe('session tabs: order and one row', () => {
  it('working sessions first, then the rest, each in the order given', () => {
    const cards = [card('a', 'waiting', true), card('b', 'working', true), card('c'), card('d', 'working', true), card('e', 'working', false)];
    assert.deepEqual(orderTabs(cards).map((c) => c.id), ['b', 'd', 'a', 'c', 'e']);
  });

  it('all tabs show when they fit; otherwise room is kept for "+N more"', () => {
    assert.equal(fitCount([100, 100, 100], 308, 80, 4), 3, 'exactly fits: no more button');
    assert.equal(fitCount([100, 100, 100], 300, 80, 4), 2, '2 tabs + the button');
    assert.equal(fitCount([100, 100, 100], 150, 80, 4), 0, 'only the button fits');
    assert.equal(fitCount([], 0, 80, 4), 0);
    const twelve = Array.from({ length: 12 }, () => 140);
    assert.equal(fitCount(twelve, 1000, 90, 4), 6);
    assert.equal(fitCount(twelve, 375 - 120, 90, 4), 1, 'a phone shows one tab and "+11 more"');
  });

  it('the selected session stays on the row, taking the last place when it would be hidden', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    assert.deepEqual(splitTabs(ids, 3, 'all'), { shown: ['a', 'b', 'c'], rest: ['d', 'e'] });
    assert.deepEqual(splitTabs(ids, 3, 'e'), { shown: ['a', 'b', 'e'], rest: ['c', 'd'] });
    assert.deepEqual(splitTabs(ids, 0, 'e'), { shown: [], rest: ids });
    assert.deepEqual(splitTabs(ids, 9, 'b'), { shown: ids, rest: [] });
  });

  it('the "+N more" list filters by name or status, case ignored', () => {
    const list = [{ n: 'Northwind API', s: 'Working' }, { n: 'Willow Studio web', s: 'Idle' }, { n: 'Sam Carter docs', s: 'Waits on you' }];
    const text = (x: { n: string; s: string }) => `${x.n} ${x.s}`;
    assert.deepEqual(filterTabs(list, 'willow', text).map((x) => x.n), ['Willow Studio web']);
    assert.deepEqual(filterTabs(list, ' WAITS ', text).map((x) => x.n), ['Sam Carter docs']);
    assert.equal(filterTabs(list, '', text).length, 3);
  });

  it("a session's name: its title, else its feature, else its folder and start time (never a raw id, never just Horus)", () => {
    assert.equal(sessionName({ id: '7f3a9c21-0b6e', name: 'Northwind API', feature: 'contact-form' }), 'Northwind API');
    assert.equal(sessionName({ id: '7f3a9c21-0b6e', feature: 'contact-form' }), 'contact-form');
    const at = new Date(2026, 11, 19, 14, 5).toISOString();
    assert.equal(sessionName({ id: '7f3a9c21-0b6e', cwd: '/work/northwind', started_at: at }), 'northwind · 14:05');
    assert.equal(sessionName({ id: '7f3a9c21-0b6e', cwd: 'C:\\work\\willow-studio\\', started_at: at }), 'willow-studio · 14:05');
    assert.equal(sessionName({ id: '7f3a9c21-0b6e' }), 'Session · 7f3a9c');
  });

  it('two unnamed sessions of one folder and minute get a short suffix each; named ones never do', () => {
    const at = new Date(2026, 11, 19, 14, 5, 10).toISOString();
    const later = new Date(2026, 11, 19, 14, 5, 40).toISOString();
    const out = withFallbackSuffixes([
      { id: 'aaaa1111', cwd: '/work/northwind', started_at: at },
      { id: 'bbbb2222', cwd: '/work/northwind', started_at: later },
      { id: 'cccc3333', cwd: '/work/willow', started_at: at },
      { id: 'dddd4444', name: 'NW · Northwind API', cwd: '/work/northwind', started_at: at },
    ]);
    assert.deepEqual(out.map((c) => sessionName(c)), ['northwind · 14:05 · aaaa', 'northwind · 14:05 · bbbb', 'willow · 14:05', 'NW · Northwind API']);
  });

  it('short names for the tags: the part before " · ", a leading capital code, else the name cut short', () => {
    assert.equal(shortSessionName({ id: 'a', name: 'NW · Northwind API' }), 'NW');
    assert.equal(shortSessionName({ id: 'a', name: 'WS - Willow Studio web' }), 'WS');
    assert.equal(shortSessionName({ id: 'a', name: 'OPS Release 1.3' }), 'OPS');
    assert.equal(shortSessionName({ id: 'a', name: 'Release notes for the launch' }), 'Release n…');
    assert.equal(shortSessionName({ id: 'a', name: 'Billing' }), 'Billing');
    assert.equal(shortSessionName({ id: 'a', feature: 'contact-form' }), 'contact-f…');
    assert.equal(shortSessionName({ id: 'a', cwd: '/work/northwind', started_at: new Date(2026, 11, 19, 9, 30).toISOString() }), '09:30');
    assert.equal(shortSessionName({ id: 'a', name: 'Northwind API rewrite · phase two' }), 'Northwind…');
  });
});
