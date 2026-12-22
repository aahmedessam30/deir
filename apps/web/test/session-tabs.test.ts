// The session tabs over the floor (src/components/sessions/tab-fit.ts): the order, how many fit on one row,
// the selected session always on the row, the "+N more" search, and each session's name.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterTabs, fitCount, orderTabs, splitTabs } from '../src/components/sessions/tab-fit.js';
import { sessionName } from '../src/lib/session-name.js';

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

  it("a session's name: its title, else its feature, else the start of its id (never just Horus)", () => {
    assert.equal(sessionName({ id: '7f3a9c21-0b6e', name: 'Northwind API', feature: 'contact-form' }), 'Northwind API');
    assert.equal(sessionName({ id: '7f3a9c21-0b6e', feature: 'contact-form' }), 'contact-form');
    assert.equal(sessionName({ id: '7f3a9c21-0b6e' }), 'Session 7f3a9c');
  });
});
