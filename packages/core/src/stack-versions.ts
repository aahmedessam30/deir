// The versions behind a project's stack, for its Stack card: Next.js 16, Laravel 13, PHP 8.4, Node.js 24,
// MySQL 8.4. The lockfile's installed version first (package-lock.json, composer.lock), then the range in
// package.json or composer.json; Node and PHP also from .nvmrc, engines, the Dockerfile and CI.
import fs from 'node:fs';
import path from 'node:path';
import { loadStacks } from './stacks.js';
import { readText } from './util/fs.js';
import { asArray, asRecord, asString } from './util/coerce.js';
import { LAYERS, LAYER_LABELS, type Stack } from './types.js';

/** One entry of the Stack card. */
export interface StackCardItem {
  id: string;
  label: string;
  version?: string;
}

/** One row of the Stack card: a layer (or the runtime) and its entries. */
export interface StackCardRow {
  layer: string;
  label: string;
  items: StackCardItem[];
}

const cache = new Map<string, { mtime: number; value: unknown }>();

/** A JSON file, parsed once per change. */
function json(file: string): Record<string, unknown> | null {
  try {
    const mtime = fs.statSync(file).mtimeMs;
    const hit = cache.get(file);
    if (hit && hit.mtime === mtime) return hit.value as Record<string, unknown> | null;
    const value = asRecord(JSON.parse(readText(file)));
    cache.set(file, { mtime, value });
    return value;
  } catch {
    return null;
  }
}

function text(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** "^16.0.3" -> "16"; with `minor`, or when the major is 0 or 1 ("1.57.0"), "8.4" and "1.57". */
function versionOf(range: string, minor = false): string | undefined {
  const m = range.match(/(\d+)(?:\.(\d+))?/);
  if (!m?.[1]) return undefined;
  return (minor || Number(m[1]) <= 1) && m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1];
}

/** Entries whose package is another's (Blade comes in laravel/framework): no version of their own. */
const NO_VERSION = new Set(['blade']);
/** Entries detected from files, with the package their version is read from. */
const PACKAGE_OF: Record<string, { npm?: string; composer?: string }> = { typescript: { npm: 'typescript' }, vite: { npm: 'vite' }, phpunit: { composer: 'phpunit/phpunit' } };

/** Everything a version can be read from in one repo. */
interface Sources {
  npm: Record<string, string>;
  npmLocked: Record<string, string>;
  composer: Record<string, string>;
  composerLocked: Record<string, string>;
  dockerfile: string;
  ci: string;
  compose: string;
  root: string;
}

function sources(root: string): Sources {
  const pkg = json(path.join(root, 'package.json')) ?? {};
  const npm: Record<string, string> = {};
  for (const f of ['dependencies', 'devDependencies', 'peerDependencies']) for (const [k, v] of Object.entries(asRecord(pkg[f]))) npm[k] = asString(v);
  const npmLocked: Record<string, string> = {};
  for (const [k, v] of Object.entries(asRecord((json(path.join(root, 'package-lock.json')) ?? {}).packages))) {
    if (k.startsWith('node_modules/') && !k.slice(13).includes('node_modules/')) npmLocked[k.slice(13)] = asString(asRecord(v).version);
  }
  const cj = json(path.join(root, 'composer.json')) ?? {};
  const composer: Record<string, string> = {};
  for (const f of ['require', 'require-dev']) for (const [k, v] of Object.entries(asRecord(cj[f]))) composer[k] = asString(v);
  const composerLocked: Record<string, string> = {};
  const lock = json(path.join(root, 'composer.lock')) ?? {};
  for (const p of [...asArray(lock.packages), ...asArray(lock['packages-dev'])]) composerLocked[asString(asRecord(p).name)] = asString(asRecord(p).version);
  let ci = '';
  const wf = path.join(root, '.github', 'workflows');
  try {
    for (const f of fs.readdirSync(wf)) ci += text(path.join(wf, f)) + '\n';
  } catch {
    // no CI workflows
  }
  const compose = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', 'compose.yml'].map((f) => text(path.join(root, f))).join('\n');
  return { npm, npmLocked, composer, composerLocked, dockerfile: text(path.join(root, 'Dockerfile')), ci, compose, root };
}

function nodeVersion(s: Sources): string | undefined {
  for (const f of ['.nvmrc', '.node-version']) {
    const v = versionOf(text(path.join(s.root, f)).replace(/^v/, ''));
    if (v) return v;
  }
  const engines = asString(asRecord((json(path.join(s.root, 'package.json')) ?? {}).engines).node);
  return (
    versionOf(s.dockerfile.match(/^FROM\s+(?:[\w.-]+\/)?node:(\d[\w.]*)/m)?.[1] ?? '') ??
    versionOf(s.ci.match(/node-version:\s*["']?(\d[\w.]*)/)?.[1] ?? '') ??
    versionOf(engines)
  );
}

function phpVersion(s: Sources): string | undefined {
  return versionOf(s.composer.php ?? '', true) ?? versionOf(s.dockerfile.match(/php:(\d+\.\d+)/)?.[1] ?? '', true) ?? versionOf(s.ci.match(/php-version:\s*["']?(\d+\.\d+)/)?.[1] ?? '', true);
}

/** Database images in compose: mysql:8.4, postgres:17, redis:7.4. */
const IMAGES: Record<string, string> = { mysql: 'mysql', mariadb: 'mariadb', postgres: 'postgres', redis: 'redis', mongodb: 'mongo', elasticsearch: 'elasticsearch', meilisearch: 'meilisearch' };

/** The version of each stack id in `root` that has one. */
export function stackVersions(root: string, stack: Partial<Stack>): Record<string, string> {
  const s = sources(root);
  const stacks = loadStacks();
  const out: Record<string, string> = {};
  for (const layer of LAYERS) {
    for (const id of stack[layer] ?? []) {
      let v: string | undefined;
      if (NO_VERSION.has(id)) continue;
      if (id === 'php') v = phpVersion(s);
      else if (id === 'node') v = nodeVersion(s);
      else {
        const rule = stacks.get(id)?.detect;
        const own = PACKAGE_OF[id];
        for (const n of [...(rule?.npm ?? []), ...(own?.npm ? [own.npm] : [])]) v ??= versionOf(s.npmLocked[n] ?? '') ?? versionOf(s.npm[n] ?? '');
        for (const n of [...(rule?.composer ?? []), ...(own?.composer ? [own.composer] : [])]) v ??= versionOf((s.composerLocked[n] ?? '').replace(/^v/, '')) ?? versionOf(s.composer[n] ?? '');
        const image = IMAGES[id];
        if (!v && image) v = versionOf(s.compose.match(new RegExp(`image:\\s*["']?(?:[\\w.-]+/)?${image}:v?(\\d[\\w.]*)`))?.[1] ?? '', true);
      }
      if (v) out[id] = v;
    }
  }
  return out;
}

/**
 * The Stack card of a project: the runtime (Node.js, where the repo has a package.json and the stack does not
 * name Node already), then each layer of the core stack, with labels and versions. `root` null: no code to read.
 */
export function stackCard(core: Partial<Stack>, root: string | null): StackCardRow[] {
  const stacks = loadStacks();
  const versions = root ? stackVersions(root, core) : {};
  const rows: StackCardRow[] = [];
  if (root && fs.existsSync(path.join(root, 'package.json')) && !(core.backend ?? []).includes('node')) {
    const node = nodeVersion(sources(root));
    rows.push({ layer: 'runtime', label: 'Runtime', items: [{ id: 'node', label: 'Node.js', ...(node ? { version: node } : {}) }] });
  }
  for (const layer of LAYERS) {
    const ids = core[layer] ?? [];
    if (!ids.length) continue;
    rows.push({ layer, label: LAYER_LABELS[layer], items: ids.map((id) => ({ id, label: stacks.get(id)?.label ?? id, ...(versions[id] ? { version: versions[id] } : {}) })) });
  }
  return rows;
}
