// The dashboard's local-mode token handling (apps/web/src/lib/session-token.ts), without a browser.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  captureToken, forgetToken, isPageTokenPath, requestHeaders, searchWithoutToken, tokenFromSearch, TOKEN_HEADER, TOKEN_KEY, withTokenParam,
  type TokenStorage,
} from '../src/lib/session-token.js';

function memory(initial: Record<string, string> = {}): TokenStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
  };
}

describe('dashboard token handling', () => {
  it('reads and removes ?token= from a query string', () => {
    assert.equal(tokenFromSearch('?token=abc'), 'abc');
    assert.equal(tokenFromSearch('a=1&token=abc&b=2'), 'abc');
    assert.equal(tokenFromSearch('?a=1'), '');
    assert.equal(searchWithoutToken('?token=abc'), '');
    assert.equal(searchWithoutToken('?a=1&token=abc&b=2'), '?a=1&b=2');
  });

  it('takes the token from the URL once, keeps it in storage, and asks to strip it from the address bar', () => {
    const store = memory();
    const cap = captureToken({ pathname: '/', search: '?token=t-123&org=northwind' }, store);
    assert.deepEqual(cap, { token: 't-123', replaceSearch: '?org=northwind' });
    assert.equal(store.data[TOKEN_KEY], 't-123');
    // After a reload without the token, the stored one is used and the URL is left alone.
    assert.deepEqual(captureToken({ pathname: '/team', search: '' }, store), { token: 't-123', replaceSearch: null });
    // A new run's link wins over the stored token.
    assert.equal(captureToken({ pathname: '/', search: '?token=t-456' }, store).token, 't-456');
    forgetToken(store);
    assert.equal(store.data[TOKEN_KEY], undefined);
  });

  it('never takes the setup or reset token of server mode as the local token', () => {
    assert.ok(isPageTokenPath('/setup') && isPageTokenPath('/reset/') && !isPageTokenPath('/'));
    const store = memory({ [TOKEN_KEY]: 'old' });
    assert.deepEqual(captureToken({ pathname: '/setup', search: '?token=setup-secret' }, store), { token: 'old', replaceSearch: null });
    assert.deepEqual(captureToken({ pathname: '/reset', search: '?token=reset-secret' }, store), { token: 'old', replaceSearch: null });
    assert.equal(store.data[TOKEN_KEY], 'old');
  });

  it('works without storage (disabled or throwing)', () => {
    const throwing: TokenStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    assert.equal(captureToken({ pathname: '/', search: '?token=x' }, throwing).token, 'x');
    assert.equal(captureToken({ pathname: '/', search: '' }, null).token, '');
    assert.doesNotThrow(() => forgetToken(throwing));
  });

  it('builds request headers and EventSource URLs', () => {
    assert.deepEqual(requestHeaders('', false), { accept: 'application/json' });
    assert.deepEqual(requestHeaders('t', true), { accept: 'application/json', 'content-type': 'application/json', [TOKEN_HEADER]: 't' });
    assert.equal(TOKEN_HEADER, 'x-deir-token');
    assert.equal(withTokenParam('/api/events', ''), '/api/events');
    assert.equal(withTokenParam('/api/events', 'a b'), '/api/events?token=a%20b');
    assert.equal(withTokenParam('/api/events?x=1', 't'), '/api/events?x=1&token=t');
  });
});
