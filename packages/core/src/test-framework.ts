// Whether a repo has a test framework, for the Definition of Done: a project with none passes on its build,
// lint and type check instead of test suites (the QA agent then suggests the first tests). project.yaml
// "tests: none | present" overrides what is found here.
import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './types.js';
import { asRecord, isRecord } from './util/coerce.js';
import { readJson, readText } from './util/fs.js';

const JS_TEST = /^(?:jest|vitest|mocha|ava|tap|jasmine|karma|uvu|@playwright\/test|playwright|cypress|@testing-library\/.+|@vitest\/.+|@jest\/.+)$/;
const PHP_TEST = /^(?:phpunit\/phpunit|pestphp\/pest|codeception\/codeception|behat\/behat)$/;
const NPM_DEFAULT_TEST = /no test specified/;
const TEST_FILES = ['phpunit.xml', 'phpunit.xml.dist', 'pest.php', 'pytest.ini', 'tox.ini', 'jest.config.js', 'jest.config.ts', 'vitest.config.ts', 'vitest.config.js', 'playwright.config.ts', 'cypress.config.ts', 'karma.conf.js'];

function deps(r: Record<string, unknown>, ...keys: string[]): string[] {
  return keys.flatMap((k) => (isRecord(r[k]) ? Object.keys(r[k] as Record<string, unknown>) : []));
}

/** Where a repo's tests come from, or null when it has no test framework. */
export function findTestFramework(root: string): string | null {
  const pkg = path.join(root, 'package.json');
  if (fs.existsSync(pkg)) {
    const r = asRecord(readJson(pkg, {}));
    const hit = deps(r, 'dependencies', 'devDependencies').find((d) => JS_TEST.test(d));
    if (hit) return `package.json: ${hit}`;
    const test = String(asRecord(r.scripts).test ?? '');
    if (test && !NPM_DEFAULT_TEST.test(test)) return `package.json: "test": "${test}"`;
  }
  const composer = path.join(root, 'composer.json');
  if (fs.existsSync(composer)) {
    const hit = deps(asRecord(readJson(composer, {})), 'require', 'require-dev').find((d) => PHP_TEST.test(d));
    if (hit) return `composer.json: ${hit}`;
  }
  const file = TEST_FILES.find((f) => fs.existsSync(path.join(root, f)));
  if (file) return file;
  const pyproject = path.join(root, 'pyproject.toml');
  if (fs.existsSync(pyproject) && /\[tool\.pytest|pytest/.test(readText(pyproject))) return 'pyproject.toml: pytest';
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) return 'Cargo.toml: cargo test';
  if (fs.existsSync(path.join(root, 'go.mod'))) return 'go.mod: go test';
  for (const dir of ['tests', 'test', '__tests__', 'spec']) {
    const d = path.join(root, dir);
    if (fs.existsSync(d) && fs.statSync(d).isDirectory() && fs.readdirSync(d).some((f) => /\.(?:test|spec)\.|Test\.php$|^test_.*\.py$/.test(f))) return `${dir}/`;
  }
  return null;
}

/** True when the project's DoD asks for build, lint and type check instead of test suites. */
export function hasNoTests(project: Project): boolean {
  if (project.tests === 'none') return true;
  if (project.tests === 'present') return false;
  return findTestFramework(project.root) === null;
}

/** The checks that stand in for tests in a project with no test framework. */
export const NO_TEST_CHECKS = ['build', 'lint', 'typecheck'] as const;
