import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { decide, findTestFramework, loadContext, requestApproval } from '@deir/core';
import { deir, designFiles, gitRepo, LARAVEL_REACT, lookedAt, sandbox, startWork, writeFiles, type Sandbox } from './helpers.js';

// The sample Laravel + React repo with no test framework: no Pest, no Vitest, no Playwright.
const NO_TESTS: Record<string, string> = {
  ...LARAVEL_REACT,
  'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11.0', 'inertiajs/inertia-laravel': '^1.0' } }),
  'package.json': JSON.stringify({ scripts: { build: 'vite build', lint: 'eslint .', test: 'echo "Error: no test specified" && exit 1' }, dependencies: { react: '^18', '@inertiajs/react': '^1' }, devDependencies: { tailwindcss: '^4' } }),
};

const slug = 'contact-form';
const dir = `.deir/features/${slug}`;
const qa = (rows: string[]) => ['# QA', '## Test evidence', '| suite | command | result | ac |', '| --- | --- | --- | --- |', ...rows, '', '## Suggested tests', 'Pest for the form request.', '', 'Verdict: PASS', ''].join('\n');
const done = (rows: string[]) => ({
  ...designFiles(slug),
  [`${dir}/spec.md`]: '- AC-1: The form sends the message\n',
  [`${dir}/review.md`]: '# Review\nVerdict: PASS\n',
  [`${dir}/security.md`]: '# Security\nVerdict: PASS\n',
  [`${dir}/qa.md`]: `Built pages: not pictured: no browser in these tests\n${qa(rows)}`,
  [`${dir}/docs.md`]: 'Docs updated: README.md\n',
});

describe('Definition of Done in a repo with no test framework', () => {
  let sb: Sandbox;
  let repo: string;
  before(() => {
    sb = sandbox();
    repo = gitRepo(sb, 'no-tests', NO_TESTS);
    const r = deir(sb, ['init', '--company', 'northwind', '--project', 'willow-studio', '--name', 'Willow Studio', '--all-agents', '--no-githooks'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    deir(sb, ['feature', 'new', 'Contact form'], { cwd: repo });
    startWork(sb, repo, slug);
    const ctx = loadContext(repo);
    for (const kind of ['G1', 'G2', 'GD'] as const) decide(ctx, requestApproval(repo, { kind, feature: slug, title: kind, requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    writeFiles(repo, designFiles(slug));
    lookedAt(repo, slug);
  });
  after(() => sb.cleanup());

  it('finds no test framework here, and finds the sample one with Pest and Vitest', () => {
    assert.equal(findTestFramework(repo), null);
    const withTests = gitRepo(sb, 'with-tests');
    assert.match(findTestFramework(withTests) ?? '', /vitest|pest/);
  });

  it('passes on build, lint and typecheck (a check the project lacks may be N/A); fails on a FAIL, a missing row, or all N/A', () => {
    const cases: [string[], number, RegExp[]][] = [
      [['| build | npm run build | PASS | AC-1 |', '| lint | npm run lint | PASS (0 problems) |', '| typecheck | npx tsc --noEmit | N/A (no TypeScript in this project) |'], 0, [/no test framework in this repo/, /DoD passed/]],
      [['| build | npm run build | PASS |', '| lint | npm run lint | FAIL (3 errors) |', '| typecheck | npx tsc --noEmit | PASS |'], 1, [/lint = FAIL/]],
      [['| build | npm run build | PASS |'], 1, [/no "lint" row/]],
      [['| build | - | N/A |', '| lint | - | N/A |', '| typecheck | - | N/A |'], 1, [/all N\/A/]],
    ];
    for (const [rows, status, says] of cases) {
      writeFiles(repo, done(rows));
      const r = deir(sb, ['gate', '--feature', slug], { cwd: repo });
      assert.equal(r.status, status, `${rows.join(' ')}\n${r.stdout}`);
      for (const re of says) assert.match(r.stdout, re, rows.join(' '));
    }
  });

  it('project.yaml "tests: present" asks for the test suites even here', () => {
    const file = `${repo}/.deir/project.yaml`;
    writeFiles(repo, { '.deir/project.yaml': `${fs.readFileSync(file, 'utf8')}tests: present\n` });
    writeFiles(repo, done(['| build | npm run build | PASS |', '| lint | npm run lint | PASS |', '| typecheck | npx tsc --noEmit | PASS |']));
    const r = deir(sb, ['gate', '--feature', slug], { cwd: repo });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /no "backend" row/);
  });
});
