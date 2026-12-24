// Builds the npm package "deir" from the workspaces and packs it: dist/npm/deir-<version>.tgz.
// The package's bin is the CLI; core, adapters and the server (with the built dashboard) travel inside it
// as bundled dependencies, so one install gives the whole of Deir. Run "npm run build" first.
//   node scripts/pack-npm.mjs            assemble dist/npm/package and pack it
//   node scripts/pack-npm.mjs --dry-run  also list the files ("npm pack --dry-run")
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'npm');
const pkgDir = path.join(out, 'package');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

// The workspaces that go inside the package, and what of each one ships.
const bundled = [
  { dir: 'packages/core', parts: ['dist', 'templates', 'data'] },
  { dir: 'packages/adapters', parts: ['dist'] },
  { dir: 'apps/server', parts: ['dist', 'public', 'web-dist'] },
];
const cli = 'packages/cli';

for (const need of [`${cli}/dist/main.js`, ...bundled.map((b) => `${b.dir}/dist/index.js`), 'apps/server/web-dist/index.html']) {
  if (!fs.existsSync(path.join(root, need))) {
    console.error(`missing ${need}: run "npm run build" first`);
    process.exit(1);
  }
}

// Compiled JavaScript only: no type declarations, build info or source maps.
const keep = (file) => !/\.(d\.ts|d\.ts\.map|js\.map|tsbuildinfo)$/.test(file);
function copy(from, to) {
  fs.cpSync(path.join(root, from), to, { recursive: true, filter: (src) => fs.statSync(src).isDirectory() || keep(src) });
}

const rootPkg = readJson('package.json');
const version = rootPkg.version;
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(pkgDir, { recursive: true });

const dependencies = {};
const peers = {}; // the clients of the optional databases: installed only by who chooses one
const internal = new Set(bundled.map((b) => readJson(`${b.dir}/package.json`).name));
for (const b of bundled) {
  const pkg = readJson(`${b.dir}/package.json`);
  const dest = path.join(pkgDir, 'node_modules', ...pkg.name.split('/'));
  for (const part of b.parts) copy(`${b.dir}/${part}`, path.join(dest, part));
  const deps = pkg.dependencies ?? {};
  for (const [name, range] of Object.entries(deps)) {
    if (internal.has(name)) continue;
    if (dependencies[name] && dependencies[name] !== range) throw new Error(`${name}: ${dependencies[name]} and ${range} in different workspaces`);
    dependencies[name] = range;
  }
  Object.assign(peers, pkg.optionalDependencies);
  // No dependencies here: npm would take them for part of the bundle and leave them empty. They are the
  // package's own dependencies instead, and Node finds them one folder up.
  const manifest = { name: pkg.name, version, license: pkg.license, type: pkg.type, main: pkg.main, exports: { '.': pkg.exports['.'].default } };
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
}
copy(`${cli}/dist`, path.join(pkgDir, 'dist'));
for (const f of ['README.md', 'README.ar.md', 'LICENSE', 'CHANGELOG.md']) fs.copyFileSync(path.join(root, f), path.join(pkgDir, f));

const cliPkg = readJson(`${cli}/package.json`);
const manifest = {
  name: 'deir',
  version,
  description: rootPkg.description,
  keywords: rootPkg.keywords,
  homepage: rootPkg.homepage,
  bugs: rootPkg.bugs,
  repository: rootPkg.repository,
  license: rootPkg.license,
  type: 'module',
  engines: rootPkg.engines,
  bin: { deir: cliPkg.bin.deir.replace(/^\.\//, '') },
  exports: { './package.json': './package.json' },
  files: ['dist', 'README.ar.md', 'CHANGELOG.md'],
  dependencies: { ...Object.fromEntries([...internal].map((n) => [n, version])), ...Object.fromEntries(Object.entries(dependencies).sort()) },
  peerDependencies: Object.fromEntries(Object.entries(peers).map(([name, v]) => [name, `^${v}`])),
  peerDependenciesMeta: Object.fromEntries(Object.keys(peers).map((name) => [name, { optional: true }])),
  bundleDependencies: [...internal],
};
fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');

const dryRun = process.argv.includes('--dry-run') ? ' --dry-run' : '';
const stdout = execSync(`npm pack --pack-destination "${out}"${dryRun}`, { cwd: pkgDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
process.stdout.write(stdout);
