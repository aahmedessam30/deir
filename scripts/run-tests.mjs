// Runs every compiled test file with node:test: tests/dist/*.test.js, and the dashboard's pure-logic
// tests in apps/web/dist/node-test/test/*.test.js. Listing files explicitly works the same on Node 20,
// 22 and 24 and on every operating system.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'tests', 'dist');
const webDir = path.join(root, 'apps', 'web', 'dist', 'node-test', 'test');
const list = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(d, f)) : []);
const files = [...list(dir), ...list(webDir)];
if (!list(dir).length) {
  console.error(`no compiled tests in ${dir}; run "npm run build" first`);
  process.exit(1);
}
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);
