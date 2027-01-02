import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { decide, loadContext, parseAcceptanceCriteria, requestApproval, updateFeature } from '@deir/core';
import { deir, designFiles, gitRepo, lookedAt, sandbox, startWork, writeFiles, type Sandbox } from './helpers.js';

describe('numbered acceptance criteria', () => {
  it('parses "- AC-<n>: <text>" lines and reports each format problem', () => {
    const cases: { text: string; ids: string[]; problems: RegExp[] }[] = [
      { text: '## Acceptance criteria\n- AC-1: Given a guest, the form shows\n* **AC-2**: Errors show inline\n```\n- AC-9: inside a code block\n```', ids: ['AC-1', 'AC-2'], problems: [] },
      { text: '- AC-1: one\n- AC-3: three', ids: ['AC-1', 'AC-3'], problems: [/AC-2 is missing/] },
      { text: '- AC-1: one\n- AC-1: again', ids: ['AC-1', 'AC-1'], problems: [/AC-1 is used twice/] },
      { text: '- AC-1:\n- AC2: no dash\n1. AC-3: numbered list\n- AC-01: zero', ids: ['AC-1'], problems: [/AC-1 has no text/, /AC2: no dash/, /AC-3: numbered/, /AC-01/] },
      { text: 'No criteria here; AC-1 is named in prose only.', ids: [], problems: [] },
    ];
    for (const c of cases) {
      const r = parseAcceptanceCriteria(c.text);
      assert.deepEqual(r.criteria.map((x) => x.id), c.ids, c.text);
      assert.equal(r.problems.length, c.problems.length, `${c.text}\n${r.problems.join('\n')}`);
      c.problems.forEach((re, i) => assert.match(r.problems[i] ?? '', re));
    }
  });
});

describe('acceptance criteria in the CLI and the Definition of Done', () => {
  let sb: Sandbox;
  let repo: string;
  const slug = 'contact-form';
  const dir = `.deir/features/${slug}`;
  const run = (...args: string[]) => deir(sb, args, { cwd: repo });
  const evidence = (...extra: string[]) => run('evidence', 'add', '--feature', slug, ...extra);

  before(() => {
    sb = sandbox();
    repo = gitRepo(sb, 'acceptance');
    assert.equal(run('init', '--company', 'northwind', '--project', 'willow-studio', '--name', 'Willow Studio', '--all-agents', '--no-githooks').status, 0);
    // No test framework: build, lint and typecheck stand in for the suites, so the criteria are what this checks.
    writeFiles(repo, { '.deir/project.yaml': `${fs.readFileSync(`${repo}/.deir/project.yaml`, 'utf8')}tests: none\n` });
    run('feature', 'new', 'Contact form');
    startWork(sb, repo, slug);
    const ctx = loadContext(repo);
    for (const kind of ['G1', 'GD', 'G2'] as const) decide(ctx, requestApproval(repo, { kind, feature: slug, title: kind, requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    writeFiles(repo, {
      ...designFiles(slug),
      [`${dir}/review.md`]: '# Review\nVerdict: PASS\n',
      [`${dir}/security.md`]: '# Security\nVerdict: PASS\n',
      [`${dir}/docs.md`]: 'Docs updated: README.md\n',
      [`${dir}/qa.md`]: '# QA\nBuilt pages: not pictured: no browser in these tests\n## Test evidence\n| suite | command | result |\n| --- | --- | --- |\n| build | npm run build | PASS |\n| lint | npm run lint | N/A |\n| typecheck | npx tsc | N/A |\n\nVerdict: PASS\n',
    });
    lookedAt(repo, slug);
  });
  after(() => sb.cleanup());

  it('deir ac check exits 1 on a bad format or no criteria, 0 when they are right', () => {
    const cases: [string, number, RegExp][] = [
      ['# Spec\nNo criteria yet.\n', 1, /no acceptance criteria/],
      ['- AC-1: Sends the message\n- AC-3: Shows a thank-you note\n', 1, /AC-2 is missing/],
      ['- AC-1: Sends the message\n- AC-2: Shows a thank-you note\n', 0, /2 acceptance criteria, AC-1 to AC-2, format OK/],
    ];
    for (const [spec, status, re] of cases) {
      writeFiles(repo, { [`${dir}/spec.md`]: spec });
      const r = run('ac', 'check', '--feature', slug);
      assert.equal(r.status, status, r.stdout + r.stderr);
      assert.match(r.stdout, re);
    }
  });

  it('deir evidence add tags a row, adds the "ac" column, replaces a re-run and refuses unknown ids', () => {
    let r = evidence('--suite', 'manual', '--command', 'walked the form | mobile width', '--result', 'FAIL (no thank-you note)', '--ac', 'AC-2');
    assert.equal(r.status, 0, r.stderr);
    r = evidence('--suite', 'manual', '--command', 'walked the form | mobile width', '--result', 'PASS', '--ac', 'ac-1, AC-2');
    assert.equal(r.status, 0, r.stderr);
    const qa = fs.readFileSync(`${repo}/${dir}/qa.md`, 'utf8');
    assert.match(qa, /\| suite \| command \| result \| ac \|\n\| --- \| --- \| --- \| --- \|/);
    assert.equal(qa.match(/walked the form/g)?.length, 1);
    assert.match(qa, /\| manual \| walked the form \\\| mobile width \| PASS \| AC-1,AC-2 \|/);
    assert.match(qa.trimEnd(), /Verdict: PASS$/);
    r = evidence('--suite', 'manual', '--command', 'x', '--result', 'PASS', '--ac', 'AC-7');
    assert.equal(r.status, 64);
    assert.match(r.stderr, /AC-7 not in spec\.md \(it has AC-1, AC-2\)/);
  });

  it('the DoD fails until every criterion has a passing tagged row, and names the missing ones', () => {
    writeFiles(repo, { [`${dir}/spec.md`]: '- AC-1: Sends the message\n- AC-2: Shows a thank-you note\n- AC-3: Rejects an empty email\n' });
    let r = run('gate', '--feature', slug);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /PASS {2}AC-1: manual PASS/);
    assert.match(r.stdout, /FAIL {2}AC-3 has no passing test/);
    evidence('--suite', 'build', '--command', 'npm test -- email', '--result', 'FAIL (1 failed)', '--ac', 'AC-3');
    r = run('gate', '--feature', slug);
    assert.match(r.stdout, /AC-3 has a failing test \(build = FAIL \(1 failed\)\)/);
    assert.equal(run('ac', 'status', '--feature', slug).status, 1);
    evidence('--suite', 'build', '--command', 'npm test -- email', '--result', 'PASS (1 passed)', '--ac', 'AC-3');
    r = run('gate', '--feature', slug);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /DoD passed/);
  });

  it('with no criteria, the full lane fails an item in progress and says what to add; a lane on "auto" passes it', () => {
    writeFiles(repo, {
      [`${dir}/spec.md`]: '# Spec\nA contact form.\n',
      [`${dir}/qa.md`]: '# QA\nBuilt pages: not pictured: no browser in these tests\n## Test evidence\n| suite | command | result |\n| --- | --- | --- |\n| build | npm run build | PASS |\n| lint | - | N/A |\n| typecheck | - | N/A |\n\nVerdict: PASS\n',
    });
    const add = /no acceptance criteria in spec\.md: the full lane requires them; add "- AC-1: <text>" lines to spec\.md/;
    const cases: [string, string[], number, RegExp][] = [
      ['full', ['gate'], 1, add],
      ['full', ['ac', 'check'], 1, add],
      ['full', ['ac', 'status'], 1, add],
      ['full', ['approval', 'request', '--kind', 'G2', '--title', 'Plan'], 0, add],
      ['fast', ['gate'], 0, /DoD passed/],
      ['fast', ['ac', 'status'], 0, /no acceptance criteria in spec\.md$/m],
    ];
    for (const [lane, args, status, re] of cases) {
      updateFeature(repo, slug, (f) => (f.lane = lane));
      const r = run(...args, '--feature', slug);
      assert.equal(r.status, status, `${lane} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, re, `${lane} ${args.join(' ')}`);
    }
  });
});
