// The messages that say what an action did (src/lib/toast.ts): how long they stay and how many show.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { currentToasts, dismissToast, holdToasts, MAX_TOASTS, resumeToasts, toast, TOAST_MS } from '../src/lib/toast.js';

const texts = () => currentToasts().map((x) => x.text);

describe('toasts', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => {
    for (const x of currentToasts()) dismissToast(x.id);
    mock.timers.reset();
  });

  it('a success leaves first; an error stays longer', () => {
    toast({ kind: 'success', text: 'saved' });
    toast({ kind: 'error', text: 'refused' });
    mock.timers.tick(TOAST_MS.success);
    assert.deepEqual(texts(), ['refused']);
    mock.timers.tick(TOAST_MS.error - TOAST_MS.success);
    assert.deepEqual(texts(), []);
  });

  it('the same message again replaces the first and starts its time over', () => {
    const first = toast({ kind: 'error', text: 'refused' });
    mock.timers.tick(TOAST_MS.error - 1);
    const second = toast({ kind: 'error', text: 'refused' });
    assert.notEqual(second, first);
    assert.deepEqual(texts(), ['refused']);
    mock.timers.tick(TOAST_MS.error - 1);
    assert.deepEqual(texts(), ['refused']);
  });

  it('keeps the newest ones only', () => {
    for (let i = 0; i <= MAX_TOASTS; i++) toast({ kind: 'success', text: String(i) });
    assert.deepEqual(texts(), Array.from({ length: MAX_TOASTS }, (_, i) => String(i + 1)));
  });

  it('stays while someone reads it', () => {
    toast({ kind: 'success', text: 'saved' });
    holdToasts();
    mock.timers.tick(TOAST_MS.success * 2);
    assert.deepEqual(texts(), ['saved']);
    resumeToasts();
    mock.timers.tick(TOAST_MS.success);
    assert.deepEqual(texts(), []);
  });
});
