// No reviewer passes a change Deir cannot see: an empty one, or one whose start is not known. The refusal says why and
// how to go on, a FAIL still counts, and work that passed stays passed once it is merged.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { checkDod, closeHomeDbs, createFeature, eventStore, handoff, loadContext, loadFeature, readLedger, runGate, runNextLine, runStatus, updateFeature, type ProjectContext } from '@deir/core';
import { fakeCodex } from './fake-codex.js';
import { deir, git, hook, initProject, sandbox, writeFiles, type Sandbox } from './helpers.js';

const REVIEWERS = [['code-reviewer', 'review.md'], ['security-reviewer', 'security.md'], ['qa-tester', 'qa.md']] as const;
const SLUG = 'wrong-total';
const SAYS = { empty: /nothing changed[\s\S]*--set[\s\S]*review it again/, unknown: /does not know where the work[\s\S]*ask the human[\s\S]*--set <branch>[\s\S]*review it again/ };

describe('a review needs a change to review', () => {
  let sb: Sandbox;
  let template: string;
  let n = 0;
  before(() => {
    sb = sandbox();
    template = initProject(sb, 'template', ['--no-githooks']);
    git(sb, template, ['add', '-A']);
    git(sb, template, ['commit', '-q', '-m', 'deir']);
  });
  after(() => sb.cleanup());

  /** A copy of the project with one open fix that has no test to write first. */
  function item(state: 'empty' | 'unknown' | 'normal') {
    const root = path.join(sb.dir, `case-${(n += 1)}`);
    fs.cpSync(template, root, { recursive: true });
    const ctx: ProjectContext = loadContext(root);
    const g = (...args: string[]) => git(sb, root, args).stdout;
    if (state === 'unknown') g('branch', 'develop');
    g('switch', '-q', '-c', 'fix/total');
    createFeature(root, { title: 'Wrong total', slug: SLUG, kind: 'fix', lane: 'fix', affects: ['backend'] });
    if (state !== 'empty') writeFiles(root, { 'app/Total.php': '<?php // fixed\n' });
    if (state === 'unknown') g('reflog', 'expire', '--expire=now', '--all');
    const write = (files: Record<string, string>) => writeFiles(root, Object.fromEntries(Object.entries(files).map(([f, c]) => [`.deir/features/${SLUG}/${f}`, c])));
    write({ 'plan.md': 'Reproduced: yes\nNo test: a word\n' });
    updateFeature(root, SLUG, (s) => void (s.stage = 'review'));
    const pass = (file: string, text = '') => write({ [file]: `Looks right. ${text}\n\nVerdict: PASS\n` });
    const give = (from: string, to = 'chief-of-staff') => handoff(ctx, { feature: SLUG, from, to });
    const line = (file: string) => checkDod(ctx.project, SLUG).lines.find((l) => l.text.startsWith(file));
    return { root, ctx, g, write, pass, give, line, load: () => loadFeature(root, SLUG) };
  }

  for (const state of ['empty', 'unknown', 'normal'] as const) {
    it(`${state}: the code reviewer, the security reviewer and QA, at the handoff and in the Definition of Done`, () => {
      for (const [role, file] of REVIEWERS) {
        const i = item(state);
        i.pass(file);
        if (state === 'normal') {
          assert.doesNotThrow(() => i.give(role), role);
          assert.equal(i.line(file)?.ok, true, role);
          continue;
        }
        assert.throws(() => i.give(role), SAYS[state], role);
        assert.notEqual(i.load().agents[role]?.status, 'done', role);
        assert.deepEqual([i.line(file)?.ok, SAYS[state].test(i.line(file)?.text ?? '')], [false, true], role);
        i.write({ [file]: 'The discount is still counted twice.\n\nVerdict: FAIL\n' });
        assert.doesNotThrow(() => i.give(role), `${role}: a FAIL is recorded`);
      }
    });
  }

  it('the runner records no round for a refused PASS, and records a FAIL', () => {
    const i = item('empty');
    i.write({ 'plan.md': 'Reproduced: yes\n- AC-1: The total is right\n', 'qa.md': '## Test evidence\n| suite | command | result | ac |\n| --- | --- | --- | --- |\n| backend | php artisan test | PASS (1 passed) | AC-1 |\n' });
    updateFeature(i.root, SLUG, (s) => void (s.run = { tests: { 'tests/TotalTest.php': 'missing' }, red: { 'AC-1': { suite: 'backend', command: 'x', result: 'FAIL', at: '' } }, edits: [], reviews: {}, rounds: [], fixing: false, limit: 3 }));
    i.write({ 'review.md': '- AC-1: PASS\n\nVerdict: PASS\n' });
    assert.throws(() => i.give('code-reviewer', 'security-reviewer'), SAYS.empty);
    assert.deepEqual([i.load().run?.reviews, i.load().run?.rounds], [{}, []]);
    i.write({ 'review.md': '- AC-1: FAIL: nothing was built\n\nVerdict: FAIL\n' });
    i.give('code-reviewer', 'backend-builder');
    assert.equal(i.load().run?.rounds[0]?.result, 'FAIL');
  });

  it('refused twice for the same reason: it stops and asks the human, until the reason is gone', () => {
    const i = item('unknown');
    i.pass('review.md');
    assert.throws(() => i.give('code-reviewer'), SAYS.unknown);
    assert.throws(() => i.give('code-reviewer'), SAYS.unknown, 'the same review handed off again is one refusal');
    assert.doesNotMatch(runNextLine(runStatus(i.ctx.project, SLUG)), /next human/);
    i.pass('review.md', 'Read again.');
    assert.throws(() => i.give('code-reviewer'), /refused twice[\s\S]*ask the human/);
    assert.match(runNextLine(runStatus(i.ctx.project, SLUG)), /next human: .*refused twice/);
    assert.throws(() => i.give('backend-builder', 'code-reviewer'), /refused twice/);
    assert.doesNotThrow(() => i.give('chief-of-staff', 'backend-builder'), 'the work itself goes on');
    closeHomeDbs();
    assert.match(hook(sb, 'stop', { session_id: 's-1' }, i.root).stdout, /next human/);

    const set = deir(sb, ['feature', 'base', SLUG, '--set', 'develop'], { cwd: i.root });
    assert.equal(set.status, 0, set.stderr);
    assert.doesNotThrow(() => i.give('backend-builder', 'code-reviewer'));
    i.pass('review.md', 'Read the right change.');
    assert.doesNotThrow(() => i.give('code-reviewer'));
    assert.equal(i.line('review.md')?.ok, true);
  });

  it('work done on main itself: the commit before it is the way on', () => {
    const i = item('empty');
    const start = i.g('rev-parse', 'HEAD');
    i.g('switch', '-q', 'main');
    writeFiles(i.root, { 'app/Total.php': '<?php // fixed\n' });
    i.g('add', 'app');
    i.g('commit', '-q', '-m', 'fix the total');
    i.pass('review.md');
    assert.throws(() => i.give('code-reviewer'), /on main itself[\s\S]*--set <commit>/);
    const same = deir(sb, ['feature', 'base', SLUG, '--set', 'main'], { cwd: i.root });
    assert.deepEqual([same.status, /the commit before the work/.test(same.stderr)], [1, true], same.stderr);
    assert.equal(deir(sb, ['feature', 'base', SLUG, '--set', start], { cwd: i.root }).status, 0);
    assert.doesNotThrow(() => i.give('code-reviewer'));
  });

  it('stays passed during and after the merge, through the git hook too; work undone before it does not', () => {
    const i = item('normal');
    for (const [role, file] of REVIEWERS) (i.pass(file), role !== 'qa-tester' && i.give(role));
    i.write({ 'qa.md': '## Test evidence\n| suite | command | result |\n| --- | --- | --- |\n| backend | php artisan test | PASS (1 passed) |\n\nVerdict: PASS\n' });
    i.give('qa-tester');
    assert.deepEqual(runGate(i.ctx.project, SLUG).missing, []);
    i.g('add', 'app');
    i.g('commit', '-q', '-m', 'fix: total\n\nDeir-Feature: wrong-total');
    i.g('switch', '-q', 'main');
    closeHomeDbs();
    assert.equal(deir(sb, ['githooks', 'install'], { cwd: i.root }).status, 0);
    const merge = git(sb, i.root, ['merge', '--no-ff', '-m', 'merge', 'fix/total'], true);
    assert.equal(merge.status, 0, merge.stderr + merge.stdout);
    for (const at of ['main', 'fix/total']) {
      i.g('switch', '-q', at);
      assert.deepEqual(checkDod(i.ctx.project, SLUG).missing, [], at);
    }
    i.g('switch', '-q', 'main');
    i.g('branch', '-q', '-D', 'fix/total');
    assert.deepEqual(checkDod(i.ctx.project, SLUG).missing, [], 'the branch is gone');

    const undone = item('normal');
    undone.pass('review.md');
    undone.give('code-reviewer');
    fs.rmSync(path.join(undone.root, 'app', 'Total.php'));
    assert.equal(undone.line('review.md')?.ok, false);
  });

  it('an older item that passed its gate keeps it; an open one follows this at its next review', () => {
    const i = item('unknown');
    i.pass('review.md');
    updateFeature(i.root, SLUG, (s) => void delete s.rules);
    assert.equal(i.line('review.md')?.ok, false);
    assert.doesNotThrow(() => i.give('architect', 'backend-builder'), 'its other handoffs go on');
    updateFeature(i.root, SLUG, (s) => void (s.gates.DoD = 'pass'));
    assert.equal(i.line('review.md')?.ok, true);
  });

  it('on Codex: no run is spent on a review with nothing to review, and a question is answered and is no review', () => {
    const codex = fakeCodex(sb);
    codex.mode('done', 'It adds the tax.\nHANDOFF: to=horus files=review.md status=done');
    closeHomeDbs();
    for (const [role] of REVIEWERS) assert.equal(deir(sb, ['agent', 'edit', role, '--tool', 'codex', '--model', 'gpt-6.2-sol'], { cwd: template }).status, 0);
    const spent = () => readLedger(sb.deirHome).filter((s) => s.source === 'codex-exec').length;
    for (const state of ['empty', 'unknown', 'normal'] as const) {
      for (const [role, file] of REVIEWERS) {
        const i = item(state);
        i.pass(file);
        closeHomeDbs();
        const run = (...args: string[]) => deir(sb, ['agent', 'run', role, '--feature', SLUG, ...args], { cwd: i.root, env: { PATH: codex.installed } });
        const before = [codex.calls().length, spent()];
        const review = run('Review the change');
        if (state === 'normal') {
          assert.equal(review.status, 0, review.stderr);
          assert.equal(i.load().agents[role]?.status, 'done', role);
          continue;
        }
        assert.equal(review.status, 1, role);
        assert.match(review.stderr, SAYS[state], role);
        assert.deepEqual([codex.calls().length, spent()], before, role);
        if (role !== 'code-reviewer' || state === 'unknown') continue;
        assert.match(run('Review the change').stderr, /refused twice/);

        const question = run('--question', 'What does the total add?');
        assert.equal(question.status, 0, question.stderr);
        assert.match(question.stdout, /It adds the tax/);
        assert.doesNotMatch(question.stdout, /handoff recorded/);
        assert.equal(i.load().agents[role], undefined, 'no status, no handoff');
        assert.ok(!eventStore(i.root, sb.deirHome).list().some((e) => e.type === 'handoff'));
        const call = codex.calls().at(-1)!;
        assert.doesNotMatch(call.prompt, /HANDOFF: to=/);
        assert.ok(!call.args.join('\n').includes("'write'"), 'it can write nothing, a verdict included');
      }
    }
    const qa = item('empty');
    updateFeature(qa.root, SLUG, (s) => void (s.stage = 'reproduce-plan'));
    closeHomeDbs();
    assert.equal(deir(sb, ['agent', 'run', 'qa-tester', '--feature', SLUG, 'Write the failing test'], { cwd: qa.root, env: { PATH: codex.installed } }).status, 0, 'QA writes its tests before there is a change');
  });
});
