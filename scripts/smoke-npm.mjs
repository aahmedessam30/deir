// Installs the packed npm package into a throwaway prefix and checks that it runs: "deir --version",
// "deir --help", and "deir office" answering /api/health. Nothing outside a temporary folder is touched.
//   node scripts/smoke-npm.mjs [<tarball>] [--port 4590]
import { execSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const argv = process.argv.slice(2);
const portAt = argv.indexOf('--port');
const port = portAt >= 0 ? Number(argv[portAt + 1]) : 4590;
const tarball = path.resolve(argv.find((a, i) => !a.startsWith('--') && i !== portAt + 1) ?? path.join(root, 'dist', 'npm', `deir-${version}.tgz`));
if (!fs.existsSync(tarball)) {
  console.error(`missing ${tarball}: run "npm run pack:npm" first`);
  process.exit(1);
}

const win = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-smoke-'));
const prefix = path.join(tmp, 'prefix');
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const bin = win ? path.join(prefix, 'deir.cmd') : path.join(prefix, 'bin', 'deir');
// The office sees only the temporary home: its own DEIR_HOME, HOME and USERPROFILE.
const env = { ...process.env, DEIR_HOME: path.join(home, '.deir'), HOME: home, USERPROFILE: home };
const q = (s) => `"${s}"`;
const run = (cmd, opts = {}) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts });

let office;
let failed = false;
try {
  console.log(`install ${path.basename(tarball)} into ${prefix}`);
  run(`npm install --global --prefix ${q(prefix)} --no-audit --no-fund ${q(tarball)}`, { cwd: tmp });

  const shown = run(`${q(bin)} --version`, { env, cwd: tmp }).trim();
  if (shown !== version) throw new Error(`deir --version printed "${shown}", expected ${version}`);
  console.log(`deir --version: ${shown}`);
  if (!run(`${q(bin)} --help`, { env, cwd: tmp }).includes('deir init')) throw new Error('deir --help does not list "deir init"');
  console.log('deir --help: ok');

  // The package runs without the database clients, and says how to install the one that is missing.
  const missing = spawnSync(`${q(bin)} data status`, { env: { ...env, DEIR_DATABASE_URL: 'postgres://u:p@127.0.0.1:1/deir' }, cwd: tmp, shell: true, encoding: 'utf8' });
  if (!missing.stderr.includes('npm install -g pg')) throw new Error(`a missing database client is not explained: ${missing.stderr}`);
  console.log('missing database client: explained');

  office = spawn(`${q(bin)} office --port ${port} --no-open`, { env, cwd: tmp, shell: true, stdio: ['ignore', 'inherit', 'inherit'], detached: !win });
  const url = `http://127.0.0.1:${port}/api/health`;
  let health;
  for (let i = 0; i < 60 && !health; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (office.exitCode !== null) throw new Error(`deir office exited with ${office.exitCode}`);
    health = await fetch(url).then((r) => (r.ok ? r.json() : undefined), () => undefined);
  }
  if (!health) throw new Error(`${url} did not answer`);
  console.log(`${url}: ${JSON.stringify(health)}`);
  const page = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text());
  if (!page.includes('<div id="root">')) throw new Error('the dashboard is not served');
  console.log('dashboard: served');
  console.log('smoke test passed');
} catch (e) {
  failed = true;
  console.error(`smoke test failed: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  if (office && office.exitCode === null) {
    if (win) {
      try {
        execSync(`taskkill /pid ${office.pid} /T /F`, { stdio: 'ignore' });
      } catch {
        // already gone
      }
    } else {
      process.kill(-office.pid, 'SIGTERM');
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
