// The features board's Done column (src/components/project/done-column.ts): the last ten done, newest first,
// and all of them once "Show all" is pressed.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { doneColumn } from '../src/components/project/done-column.js';

describe('the Done column', () => {
  it('shows the ten done last, newest first by when they were done, and all of them when asked', () => {
    // Twelve items done on days 01 to 12, listed out of order; one has no done time and counts by its last change.
    const days = [5, 12, 1, 9, 3, 11, 7, 2, 10, 4, 8, 6];
    const items = days.map((d) => {
      const day = `2026-11-${String(d).padStart(2, '0')}T10:00:00Z`;
      return d === 8 ? { slug: `item-${d}`, done_at: null, updated_at: day } : { slug: `item-${d}`, done_at: day, updated_at: '2026-01-01T00:00:00Z' };
    });
    const short = doneColumn(items, false);
    assert.deepEqual(
      short.shown.map((f) => f.slug),
      ['item-12', 'item-11', 'item-10', 'item-9', 'item-8', 'item-7', 'item-6', 'item-5', 'item-4', 'item-3'],
    );
    assert.equal(short.hidden, 2);
    const all = doneColumn(items, true);
    assert.equal(all.shown.length, 12);
    assert.deepEqual(all.shown.slice(-2).map((f) => f.slug), ['item-2', 'item-1']);
    assert.equal(all.hidden, 0);
  });
});
