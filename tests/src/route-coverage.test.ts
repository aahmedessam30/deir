// Every API route is in the route list (routes.ts) and has a test: the list and the controllers name the same
// routes, and each path appears in a test file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { API_ROUTES, createServerApp } from '@deir/server';
import { sandbox } from './helpers.js';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
}

describe('route coverage', () => {
  it('lists exactly the routes the controllers answer', async () => {
    const sb = sandbox();
    const app = await createServerApp({ home: sb.deirHome, token: 'coverage-token-0123456789abcdef', database: ':memory:' });
    try {
      const stack = (app.handler as unknown as { router: { stack: Layer[] } }).router.stack;
      const served = stack
        .filter((l) => l.route)
        .flatMap((l) => Object.keys(l.route!.methods).filter((m) => m !== '_all').map((m) => `${m.toUpperCase()} ${l.route!.path}`));
      assert.deepEqual([...new Set(served)].sort(), [...API_ROUTES].sort());
    } finally {
      await app.close();
      sb.cleanup();
    }
  });

  it('names every route in a test', () => {
    const tests = fs.readdirSync(src).filter((f) => f.endsWith('.test.ts') && f !== 'route-coverage.test.ts').map((f) => fs.readFileSync(path.join(src, f), 'utf8')).join('\n');
    const missing = API_ROUTES.filter((r) => {
      const p = r.split(' ')[1] ?? '';
      // ":name" stands for any value in the test's URL.
      const re = new RegExp(p.split('/').map((seg) => (seg.startsWith(':') ? '[^/\'"`?]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/') + '(?![\\w/-])');
      return !re.test(tests.replace(/\$\{[^}]+\}/g, 'x'));
    });
    assert.deepEqual(missing, []);
  });
});
