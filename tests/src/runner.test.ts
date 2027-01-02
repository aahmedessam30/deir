import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { decide, loadContext, requestApproval, updateFeature } from '@deir/core';
import { deir, designFiles, hook, initProject, lookedAt, sandbox, startWork, writeFiles, type Sandbox } from './helpers.js';

// The runner of one item, driven through the CLI as the agents drive it: tests first (RED), build until green,
// per-criterion review, at most 3 failed rounds.
describe('the runner: tests first, green before review, per-criterion verdicts, 3 failed rounds', () => {
  let sb: Sandbox;
  let repo: string;
  const slug = 'contact-form';
  const dir = `.deir/features/${slug}`;
  const testFile = 'tests/Feature/ContactTest.php';
  const run = (args: string[], env?: NodeJS.ProcessEnv) => deir(sb, args, { cwd: repo, ...(env ? { env } : {}) });
  const handoff = (from: string, to: string) => run(['handoff', '--feature', slug, '--from', from, '--to', to]);
  const red = (acs: string, result = 'FAIL (1 failed)') =>
    run(['evidence', 'add', '--feature', slug, '--stage', 'red', '--suite', 'backend', '--command', 'php artisan test --filter Contact', '--result', result, '--ac', acs]);
  const review = (lines: string) => writeFiles(repo, { [`${dir}/review.md`]: `# Review\n${lines}\nVerdict: ${/FAIL/.test(lines) ? 'FAIL' : 'PASS'}\n` });

  before(() => {
    sb = sandbox();
    repo = initProject(sb, 'runner'); // Laravel + Pest: the project has a test framework
    assert.equal(run(['feature', 'new', 'Contact form']).status, 0);
    startWork(sb, repo, slug);
    const ctx = loadContext(repo);
    for (const kind of ['G1', 'GD', 'G2'] as const) decide(ctx, requestApproval(repo, { kind, feature: slug, title: kind, requested_by: 'chief-of-staff' }).id, 'approved', 'chat');
    writeFiles(repo, {
      ...designFiles(slug),
      [`${dir}/spec.md`]: '# Spec\n- AC-1: Sends the message\n- AC-2: Shows a thank-you note\n',
      [testFile]: "<?php\nit('sends the message', fn () => expect(true)->toBeFalse());\n",
    });
    lookedAt(repo, slug);
  });
  after(() => sb.cleanup());

  it('applies to an item already in progress: back to QA first, naming the criteria without a RED run', () => {
    updateFeature(repo, slug, (f) => (f.stage = 'review'));
    const r = handoff('code-reviewer', 'security-reviewer');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /was in progress before its tests were written.*AC-1, AC-2 need a failing \(RED\) run first/);
    assert.match(run(['gate', '--feature', slug]).stdout, /FAIL {2}runner \(tests, round 1\): this item was in progress/);
    updateFeature(repo, slug, (f) => (f.stage = 'plan'));
    assert.doesNotMatch(run(['run', 'next', '--feature', slug]).stdout, /in progress/);
  });

  it('refuses the build until the spec has criteria and QA recorded the test files and a RED run for every criterion', () => {
    const spec = fs.readFileSync(`${repo}/${dir}/spec.md`, 'utf8');
    writeFiles(repo, { [`${dir}/spec.md`]: '# Spec\nA contact form.\n' });
    let r = handoff('architect', 'backend-builder');
    assert.equal(r.status, 1, 'the full lane starts no code without criteria');
    assert.match(r.stderr, /the build of contact-form cannot start: no acceptance criteria in spec\.md.*"- AC-1: <text>"/);
    writeFiles(repo, { [`${dir}/spec.md`]: spec });
    r = handoff('architect', 'backend-builder');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the tests come first.*AC-1, AC-2/);
    assert.equal(handoff('architect', 'qa-tester').status, 0, 'QA may start: it writes the tests first');
    assert.equal(run(['run', 'tests', '--feature', slug, '--files', testFile]).status, 0);
    r = red('AC-1', 'PASS (1 passed)');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a RED run fails/);
    assert.equal(red('AC-1').status, 0);
    r = handoff('qa-tester', 'backend-builder');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no failing \(RED\) test run is recorded for AC-2/);
    assert.equal(red('AC-2').status, 0);
    assert.equal(handoff('qa-tester', 'backend-builder').status, 0);
  });

  it('refuses the review until every criterion is green and a changed test file has a recorded reason', () => {
    let r = handoff('backend-builder', 'code-reviewer');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /AC-1 has no passing test, AC-2 has no passing test/);
    assert.equal(run(['evidence', 'add', '--feature', slug, '--suite', 'backend', '--command', 'php artisan test', '--result', 'PASS (2 passed)', '--ac', 'AC-1,AC-2']).status, 0);
    fs.appendFileSync(`${repo}/${testFile}`, "it('shows a thank-you note', fn () => expect(true)->toBeTrue());\n");
    r = handoff('backend-builder', 'code-reviewer');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ContactTest\.php changed since QA wrote the tests/);
    assert.equal(run(['run', 'edit', '--feature', slug, '--file', testFile, '--reason', 'the thank-you test was missing', '--by', 'backend-builder']).status, 0);
    r = handoff('backend-builder', 'code-reviewer');
    assert.match(r.stderr, /the built pages come before the code review/);
    fs.appendFileSync(`${repo}/${dir}/qa.md`, '\nBuilt pages: not pictured: no browser on this machine\n');
    assert.equal(handoff('backend-builder', 'code-reviewer').status, 0);
    assert.match(run(['run', 'status', '--feature', slug]).stdout, /test changed: tests\/Feature\/ContactTest\.php by backend-builder: the thank-you test was missing/);
  });

  it('needs a verdict per criterion, sends a FAIL back to the builders, and stops after the third failed round', () => {
    review('All good.');
    let r = handoff('code-reviewer', 'qa-tester');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /review\.md needs a verdict for each criterion.*no verdict for AC-1, AC-2/);
    for (const round of [1, 2, 3]) {
      if (round === 2) {
        r = handoff('code-reviewer', 'security-reviewer');
        assert.equal(r.status, 1);
        assert.match(r.stderr, /review\.md is unchanged since review round 1/);
      }
      review(`- AC-1: PASS\n- AC-2: FAIL: round ${round}, the note never shows`);
      r = handoff('code-reviewer', 'security-reviewer');
      assert.equal(r.status, 1, `round ${round}`);
      if (round === 3) break;
      assert.match(r.stderr, new RegExp(`review round ${round} failed: AC-2 \\(code-reviewer: round ${round}, the note never shows\\)`));
      assert.match(run(['run', 'next', '--feature', slug]).stdout, /next backend-builder \+ frontend-builder/);
      assert.equal(handoff('code-reviewer', 'backend-builder').status, 0);
      assert.equal(handoff('backend-builder', 'code-reviewer').status, 0);
    }
    assert.match(r.stderr, /3 review rounds failed \(the limit is 3\)/);
    r = handoff('code-reviewer', 'backend-builder');
    assert.equal(r.status, 1, 'a stopped runner goes nowhere until the human resumes it');
    const stop = hook(sb, 'stop', { session_id: 'runner-test' }, repo);
    assert.match(String(JSON.parse(stop.stdout).systemMessage), /\(stopped, round 4\): next human: 3 review rounds failed.*ask the human/);
  });

  it('is resumed by the human only, and a round where every reviewer passes every criterion lets the lane go on', () => {
    assert.equal(run(['run', 'resume', '--feature', slug], { CLAUDECODE: '1' }).status, 3);
    assert.match(run(['run', 'resume', '--feature', slug]).stdout, /up to 6 failed review rounds/);
    assert.equal(handoff('code-reviewer', 'backend-builder').status, 0);
    assert.equal(handoff('backend-builder', 'code-reviewer').status, 0);
    review('- AC-1: PASS\n- **AC-2**: **PASS**');
    assert.equal(handoff('code-reviewer', 'qa-tester').status, 0);
    let r = handoff('qa-tester', 'security-reviewer');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /qa\.md needs a verdict for each criterion/);
    fs.appendFileSync(`${repo}/${dir}/qa.md`, '\n## Acceptance criteria\n- AC-1: PASS\n- AC-2: PASS\n');
    r = handoff('qa-tester', 'security-reviewer');
    assert.equal(r.status, 0, r.stderr);
    const status = JSON.parse(run(['run', 'status', '--feature', slug, '--json']).stdout) as { stage: string; round: number; failedRounds: number };
    assert.deepEqual([status.stage, status.round, status.failedRounds], ['passed', 4, 3]);
    assert.match(run(['gate', '--feature', slug]).stdout, /PASS {2}runner: every criterion passed review in round 4/);
  });
});
