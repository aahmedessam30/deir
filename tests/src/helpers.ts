// Test helpers: temporary HOME / DEIR_HOME, temporary git repos, and running the compiled CLI.
// Nothing here touches the real home folder or the user's git config.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beginLook, closeHomeDbs, endLook, loadProject, recordRed, recordReview, recordTests, saveDatabaseChoice } from '@deir/core';
import { newDatabase, SUITE_SERVER } from './databases.js';

export const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages', 'cli', 'dist', 'main.js');

/** A sandbox: temp HOME and DEIR_HOME, and an env to run things in it. */
export interface Sandbox {
  dir: string;
  home: string;
  deirHome: string;
  env: NodeJS.ProcessEnv;
  cleanup(): void;
}

/** Create a sandbox and point process.env.DEIR_HOME at it (for in-process core calls). */
export function sandbox(): Sandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deir-test-'));
  const home = path.join(dir, 'home');
  const deirHome = path.join(home, '.deir');
  fs.mkdirSync(home, { recursive: true });
  const gitconfig = path.join(home, '.gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = Deir Test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n');
  const database = SUITE_SERVER && newDatabase(SUITE_SERVER);
  if (database) saveDatabaseChoice(deirHome, database.url);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    HOME: home,
    USERPROFILE: home,
    DEIR_HOME: deirHome,
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const previous = process.env.DEIR_HOME;
  process.env.DEIR_HOME = deirHome;
  return {
    dir,
    home,
    deirHome,
    env,
    cleanup() {
      closeHomeDbs(); // an open database file cannot be deleted on Windows
      database?.drop();
      if (previous === undefined) delete process.env.DEIR_HOME;
      else process.env.DEIR_HOME = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Result of a process run. */
export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Run the compiled CLI. */
export function deir(sb: Sandbox, args: string[], opts: { cwd: string; input?: string; env?: NodeJS.ProcessEnv }): RunResult {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: opts.cwd,
    env: { ...sb.env, ...(opts.env ?? {}) },
    input: opts.input ?? '',
    encoding: 'utf8',
  });
  return { status: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** Run a hook with a JSON payload. */
export function hook(sb: Sandbox, event: string, payload: Record<string, unknown>, cwd: string): RunResult {
  return deir(sb, ['hook', event], { cwd, input: JSON.stringify({ cwd, ...payload }) });
}

/** Run git in the sandbox. Throws on failure unless `allowFail`. */
export function git(sb: Sandbox, cwd: string, args: string[], allowFail = false, input = ''): RunResult {
  const r = spawnSync('git', args, { cwd, env: sb.env, encoding: 'utf8', input });
  const res = { status: r.status ?? -1, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() };
  if (!allowFail && res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  return res;
}

/** Write files (path -> content) under a folder. */
export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

/** A Laravel + Inertia React project, like Willow Studio. */
export const LARAVEL_REACT: Record<string, string> = {
  'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0', 'inertiajs/inertia-laravel': '^1.0' }, 'require-dev': { 'pestphp/pest': '^3.0' } }),
  'package.json': JSON.stringify({ dependencies: { react: '^18', '@inertiajs/react': '^1' }, devDependencies: { tailwindcss: '^4', vitest: '^2', '@playwright/test': '^1' } }),
  'tsconfig.json': '{}',
  '.env.example': 'DB_CONNECTION=mysql\n',
  '.github/workflows/ci.yml': 'name: ci\n',
};

/** Make a git repo with the given files committed on main. */
export function gitRepo(sb: Sandbox, name: string, files: Record<string, string> = LARAVEL_REACT): string {
  const dir = path.join(sb.dir, name);
  fs.mkdirSync(dir, { recursive: true });
  git(sb, dir, ['init', '-q', '-b', 'main']);
  writeFiles(dir, files);
  git(sb, dir, ['add', '-A']);
  git(sb, dir, ['commit', '-q', '-m', 'initial']);
  return dir;
}

/**
 * gitRepo + deir init (company northwind, project willow-studio) with the whole roster (--all-agents), as
 * most tests hand work to any agent. Pass staffed: true for the stack-aware staff "deir init" picks.
 */
export function initProject(sb: Sandbox, name = 'repo', extra: string[] = [], opts: { staffed?: boolean } = {}): string {
  const dir = gitRepo(sb, name);
  const r = deir(sb, ['init', '--company', 'northwind', '--project', 'willow-studio', '--name', 'Willow Studio', ...(opts.staffed ? [] : ['--all-agents']), ...extra], { cwd: dir });
  if (r.status !== 0) throw new Error(`init failed: ${r.stderr}`);
  return dir;
}

/** A design.md with every section the design gate asks for. */
const sections = (names: string[]) => names.map((h) => `## ${h}\nSee the pictures.\n`).join('\n');
export const DESIGN_MD = `Kind: new product\nSurface: app\n\n${sections(['The idea', 'Type', 'Colour', 'Spacing', 'Components and states', 'Motion', 'Phone', 'RTL'])}`;

/** design.md of a change to a page that exists, and the pictures of that page as it was. */
export const changeFiles = (reach: string): Record<string, string> => ({
  'design.md': `Kind: change\nReach: ${reach}\n\n${sections(['New and reused', 'States', 'Phone', 'RTL'])}`,
  'design/current-checkout-desktop.png': 'png',
  'design/current-checkout-phone.png': 'png',
  'design-review.md': `## The look\nIt belongs here.\nReach: ${reach}\nVerdict: ACCEPTED\n`,
});

/** The UI designer's and the design critic's files for an item, with any of them replaced or removed (null). */
export function designFiles(slug: string, over: Record<string, string | null> = {}): Record<string, string> {
  const all: Record<string, string | null> = {
    'design.md': DESIGN_MD,
    'design/checkout-desktop.png': 'png',
    'design/checkout-phone.png': 'png',
    'design-review.md': '## The look\nProfessional work.\nVerdict: ACCEPTED\n',
    ...over,
  };
  return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== null).map(([f, c]) => [`.deir/features/${slug}/${f}`, c]));
}

/** The critic's own look at the files that are there now, for a brief that names the examples. */
export function lookedAt(root: string, slug: string): void {
  const brief = path.join(root, '.deir', 'features', slug, 'brief.md');
  if (!/^Examples:/m.test(fs.readFileSync(brief, 'utf8'))) fs.appendFileSync(brief, '\nExamples: none, go on without\n');
  beginLook(root, slug, 'critic', true);
  endLook(root, slug);
}

/** Files that satisfy the Definition of Done for a Laravel + React project with UI (GD approved aside). */
export function doneFiles(slug: string): Record<string, string> {
  const d = `.deir/features/${slug}`;
  return {
    ...designFiles(slug),
    [`${d}/spec.md`]: '# Spec\n## Acceptance criteria\n- AC-1: The form sends the message\n',
    [`${d}/review.md`]: '# Review\nAll good.\n- AC-1: PASS\nVerdict: PASS\n',
    [`${d}/security.md`]: '# Security\nNo findings.\nVerdict: PASS\n',
    [`${d}/qa.md`]: [
      '# QA',
      '## Test evidence',
      '| suite | command | result | ac |',
      '| --- | --- | --- | --- |',
      '| backend | php artisan test | PASS (12 passed) | AC-1 |',
      '| frontend | npx vitest run | PASS (8 passed) |',
      '| e2e | npx playwright test | PASS (3 passed) |',
      '| a11y | npx playwright test a11y | PASS (0 violations) |',
      '',
      '- AC-1: PASS',
      'Built pages: not pictured: no browser in these tests',
      '',
      'Verdict: PASS',
      '',
    ].join('\n'),
    [`${d}/docs.md`]: 'Docs updated: README.md\n',
  };
}

/** The item's own branch with a small change on it: what a reviewer passes. */
export function startWork(sb: Sandbox, root: string, slug: string): void {
  git(sb, root, ['switch', '-q', '-c', `deir/${slug}`]);
  writeFiles(root, { [`app/${slug}.php`]: `<?php // ${slug}\n` });
}

/** What the runner asks before a build: a spec with one criterion, its test file and the failing (RED) run. */
export function testsFirst(root: string, slug: string): void {
  const test = 'tests/Feature/ContactTest.php';
  writeFiles(root, { [`.deir/features/${slug}/spec.md`]: '# Spec\n- AC-1: The form sends the message\n', [test]: "<?php\nit('AC-1: sends the message');\n" });
  const project = loadProject(root);
  recordTests(project, slug, [test]);
  recordRed(project, slug, { suite: 'backend', command: 'php artisan test', result: 'FAIL (1 failed)', acs: ['AC-1'] });
}

/** Write doneFiles and take the runner through its loop: the tests first with their RED run, then a passed review round. */
export function finishFeature(root: string, slug: string): void {
  testsFirst(root, slug);
  writeFiles(root, doneFiles(slug));
  lookedAt(root, slug);
  for (const role of ['code-reviewer', 'qa-tester']) recordReview(loadProject(root), slug, role);
}
